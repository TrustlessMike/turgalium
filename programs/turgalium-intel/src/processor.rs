use solana_program::{
    account_info::{next_account_info, AccountInfo},
    clock::Clock,
    entrypoint::ProgramResult,
    program::{invoke, invoke_signed},
    pubkey::Pubkey,
    rent::Rent,
    sysvar::Sysvar,
};
use solana_system_interface::{instruction as system_instruction, program as system_program};

use crate::error::IntelError;
use crate::instruction::IntelInstruction;
use crate::math::{
    compute_ema_mae_bps, validate_weight_shift, validate_weights, verify_apr_apy_consistency,
    BPS_DENOMINATOR, MAX_REGIME_CODE, MAX_RISK_TIER, NUM_WEIGHTS, PROTOCOL_FEE_BPS,
    VALID_REGIME_MASK,
};
use crate::state::{
    IntelEngineState, StrategyRecord, INTEL_STATE_SEED, STATE_VERSION, STRATEGY_RECORD_SEED,
};

/// Main program instruction dispatcher.
pub fn process_instruction(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    instruction_data: &[u8],
) -> ProgramResult {
    let ix = IntelInstruction::unpack(instruction_data)?;
    match ix {
        IntelInstruction::InitializeEngine {
            initial_regime_code,
            initial_weights_bps,
            initial_policy_hash,
            protocol_fee_bps,
        } => process_initialize_engine(
            program_id,
            accounts,
            initial_regime_code,
            initial_weights_bps,
            initial_policy_hash,
            protocol_fee_bps,
        ),
        IntelInstruction::PublishStrategySnapshot {
            strategy_key_hash,
            output_mint,
            apr_bps,
            apy_bps,
            compounding_periods,
            tvl_usd_k,
            risk_tier,
            regime_mask,
            score_bps,
            one_click_enabled,
        } => process_publish_strategy_snapshot(
            program_id,
            accounts,
            strategy_key_hash,
            output_mint,
            apr_bps,
            apy_bps,
            compounding_periods,
            tvl_usd_k,
            risk_tier,
            regime_mask,
            score_bps,
            one_click_enabled,
        ),
        IntelInstruction::RecordOutcomeAndEvolve {
            strategy_key_hash,
            predicted_apy_bps,
            realized_apy_bps,
            new_regime_code,
            new_weights_bps,
            new_policy_hash,
        } => process_record_outcome_and_evolve(
            program_id,
            accounts,
            strategy_key_hash,
            predicted_apy_bps,
            realized_apy_bps,
            new_regime_code,
            new_weights_bps,
            new_policy_hash,
        ),
        IntelInstruction::AssertStrategyGuard {
            max_staleness_slots,
            min_apy_bps,
            max_risk_tier,
        } => process_assert_strategy_guard(
            program_id,
            accounts,
            max_staleness_slots,
            min_apy_bps,
            max_risk_tier,
        ),
    }
}

pub(crate) fn ensure_pda_allocated<'a>(
    payer: &AccountInfo<'a>,
    target_pda: &AccountInfo<'a>,
    system_program_info: Option<&AccountInfo<'a>>,
    program_id: &Pubkey,
    space: usize,
    signer_seeds: &[&[u8]],
) -> Result<(), IntelError> {
    if target_pda.owner == program_id {
        if target_pda.data_len() < space {
            return Err(IntelError::InvalidAccountData);
        }
        return Ok(());
    }

    if target_pda.owner != &system_program::ID || !target_pda.data_is_empty() {
        return Err(IntelError::InvalidAccountOwner);
    }

    let sys_prog = system_program_info.ok_or(IntelError::InvalidSystemProgram)?;
    if sys_prog.key != &system_program::ID {
        return Err(IntelError::InvalidSystemProgram);
    }

    let rent = Rent::get().map_err(|_| IntelError::InvalidAccountData)?;
    let required_lamports = rent.minimum_balance(space);
    let existing_lamports = target_pda.lamports();

    if existing_lamports == 0 {
        // Unfunded PDA fast path: single atomic SystemProgram::CreateAccount CPI.
        let create_ix = system_instruction::create_account(
            payer.key,
            target_pda.key,
            required_lamports,
            space as u64,
            program_id,
        );
        invoke_signed(
            &create_ix,
            &[payer.clone(), target_pda.clone(), sys_prog.clone()],
            &[signer_seeds],
        )
        .map_err(|_| IntelError::InvalidSystemProgram)?;
    } else {
        // Dust-griefing / pre-funded PDA DoS immunity:
        // If someone transferred lamports to the PDA prior to initialization, `create_account`
        // would revert with AccountAlreadyInUse. Top up only the rent deficit, then allocate & assign.
        let deficit = required_lamports.saturating_sub(existing_lamports);
        if deficit > 0 {
            let transfer_ix = system_instruction::transfer(payer.key, target_pda.key, deficit);
            invoke(
                &transfer_ix,
                &[payer.clone(), target_pda.clone(), sys_prog.clone()],
            )
            .map_err(|_| IntelError::InvalidSystemProgram)?;
        }

        let alloc_ix = system_instruction::allocate(target_pda.key, space as u64);
        invoke_signed(
            &alloc_ix,
            &[target_pda.clone(), sys_prog.clone()],
            &[signer_seeds],
        )
        .map_err(|_| IntelError::InvalidSystemProgram)?;

        let assign_ix = system_instruction::assign(target_pda.key, program_id);
        invoke_signed(
            &assign_ix,
            &[target_pda.clone(), sys_prog.clone()],
            &[signer_seeds],
        )
        .map_err(|_| IntelError::InvalidSystemProgram)?;
    }

    Ok(())
}

fn process_initialize_engine(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    initial_regime_code: u8,
    initial_weights_bps: [u16; NUM_WEIGHTS],
    initial_policy_hash: [u8; 32],
    protocol_fee_bps: u16,
) -> ProgramResult {
    // Hard zero-fee invariant check before touching state.
    if protocol_fee_bps != PROTOCOL_FEE_BPS {
        return Err(IntelError::NonZeroProtocolFee.into());
    }
    if initial_regime_code > MAX_REGIME_CODE {
        return Err(IntelError::InvalidRegimeCode.into());
    }
    if initial_policy_hash == [0u8; 32] {
        return Err(IntelError::ZeroPolicyHash.into());
    }
    validate_weights(&initial_weights_bps)?;

    let account_iter = &mut accounts.iter();
    let authority_info = next_account_info(account_iter)?;
    let state_pda_info = next_account_info(account_iter)?;
    let system_program_info = account_iter.next();

    if !authority_info.is_signer {
        return Err(IntelError::MissingRequiredSignature.into());
    }
    if !state_pda_info.is_writable {
        return Err(IntelError::InvalidAccountData.into());
    }

    let (expected_pda, bump) = IntelEngineState::derive_pda(authority_info.key, program_id);
    if state_pda_info.key != &expected_pda {
        return Err(IntelError::InvalidPda.into());
    }

    let seeds: [&[u8]; 3] = [INTEL_STATE_SEED, authority_info.key.as_ref(), &[bump]];
    ensure_pda_allocated(
        authority_info,
        state_pda_info,
        system_program_info,
        program_id,
        IntelEngineState::LEN,
        &seeds,
    )?;

    // Reject re-initialization if discriminator is already populated.
    {
        let existing = state_pda_info.try_borrow_data()?;
        if existing.len() < IntelEngineState::LEN {
            return Err(IntelError::InvalidAccountData.into());
        }
        if existing[0..8] != [0u8; 8] {
            return Err(IntelError::AlreadyInitialized.into());
        }
    }

    let current_slot = Clock::get()?.slot;
    let state = IntelEngineState {
        version: STATE_VERSION,
        authority: authority_info.key.to_bytes(),
        policy_epoch: 0,
        regime_code: initial_regime_code,
        weights_bps: initial_weights_bps,
        observations_count: 0,
        mae_bps: 0,
        policy_hash: initial_policy_hash,
        last_updated_slot: current_slot,
        protocol_fee_bps: PROTOCOL_FEE_BPS,
        bump,
    };

    let mut data = state_pda_info.try_borrow_mut_data()?;
    state.pack(&mut data)?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn process_publish_strategy_snapshot(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    strategy_key_hash: [u8; 32],
    output_mint: [u8; 32],
    apr_bps: u32,
    apy_bps: u32,
    compounding_periods: u16,
    tvl_usd_k: u32,
    risk_tier: u8,
    regime_mask: u8,
    score_bps: u16,
    one_click_enabled: bool,
) -> ProgramResult {
    if strategy_key_hash == [0u8; 32] || output_mint == [0u8; 32] {
        return Err(IntelError::InvalidStrategyKey.into());
    }
    verify_apr_apy_consistency(apr_bps, apy_bps, compounding_periods)?;
    if risk_tier > MAX_RISK_TIER {
        return Err(IntelError::InvalidRiskTier.into());
    }
    if regime_mask == 0 || regime_mask > VALID_REGIME_MASK {
        return Err(IntelError::InvalidRegimeMask.into());
    }
    if score_bps > BPS_DENOMINATOR {
        return Err(IntelError::InvalidScore.into());
    }

    let account_iter = &mut accounts.iter();
    let authority_info = next_account_info(account_iter)?;
    let state_pda_info = next_account_info(account_iter)?;
    let strategy_pda_info = next_account_info(account_iter)?;
    let system_program_info = account_iter.next();

    if !authority_info.is_signer {
        return Err(IntelError::MissingRequiredSignature.into());
    }
    if state_pda_info.owner != program_id {
        return Err(IntelError::InvalidAccountOwner.into());
    }
    if !strategy_pda_info.is_writable {
        return Err(IntelError::InvalidAccountData.into());
    }

    let state = IntelEngineState::unpack(&state_pda_info.try_borrow_data()?)?;
    if state.protocol_fee_bps != PROTOCOL_FEE_BPS {
        return Err(IntelError::NonZeroProtocolFee.into());
    }
    let state_authority = Pubkey::new_from_array(state.authority);
    if authority_info.key != &state_authority {
        return Err(IntelError::UnauthorizedAuthority.into());
    }
    let (expected_state_pda, _) = IntelEngineState::derive_pda(&state_authority, program_id);
    if state_pda_info.key != &expected_state_pda {
        return Err(IntelError::InvalidPda.into());
    }

    let (expected_strategy_pda, bump) =
        StrategyRecord::derive_pda(state_pda_info.key, &strategy_key_hash, program_id);
    if strategy_pda_info.key != &expected_strategy_pda {
        return Err(IntelError::InvalidPda.into());
    }

    let seeds: [&[u8]; 4] = [
        STRATEGY_RECORD_SEED,
        state_pda_info.key.as_ref(),
        &strategy_key_hash,
        &[bump],
    ];
    ensure_pda_allocated(
        authority_info,
        strategy_pda_info,
        system_program_info,
        program_id,
        StrategyRecord::LEN,
        &seeds,
    )?;

    let current_slot = Clock::get()?.slot;
    let record = StrategyRecord {
        strategy_key_hash,
        output_mint,
        apr_bps,
        apy_bps,
        compounding_periods,
        tvl_usd_k,
        risk_tier,
        regime_mask,
        score_bps,
        one_click_enabled,
        updated_slot: current_slot,
        bump,
    };

    let mut data = strategy_pda_info.try_borrow_mut_data()?;
    record.pack(&mut data)?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn process_record_outcome_and_evolve(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    strategy_key_hash: [u8; 32],
    predicted_apy_bps: u32,
    realized_apy_bps: u32,
    new_regime_code: u8,
    new_weights_bps: [u16; NUM_WEIGHTS],
    new_policy_hash: [u8; 32],
) -> ProgramResult {
    if strategy_key_hash == [0u8; 32] {
        return Err(IntelError::InvalidStrategyKey.into());
    }
    if new_regime_code > MAX_REGIME_CODE {
        return Err(IntelError::InvalidRegimeCode.into());
    }
    if new_policy_hash == [0u8; 32] {
        return Err(IntelError::ZeroPolicyHash.into());
    }
    validate_weights(&new_weights_bps)?;

    let account_iter = &mut accounts.iter();
    let authority_info = next_account_info(account_iter)?;
    let state_pda_info = next_account_info(account_iter)?;

    if !authority_info.is_signer {
        return Err(IntelError::MissingRequiredSignature.into());
    }
    if state_pda_info.owner != program_id {
        return Err(IntelError::InvalidAccountOwner.into());
    }
    if !state_pda_info.is_writable {
        return Err(IntelError::InvalidAccountData.into());
    }

    let mut state = IntelEngineState::unpack(&state_pda_info.try_borrow_data()?)?;
    if state.protocol_fee_bps != PROTOCOL_FEE_BPS {
        return Err(IntelError::NonZeroProtocolFee.into());
    }
    let state_authority = Pubkey::new_from_array(state.authority);
    if authority_info.key != &state_authority {
        return Err(IntelError::UnauthorizedAuthority.into());
    }
    let (expected_state_pda, _) = IntelEngineState::derive_pda(&state_authority, program_id);
    if state_pda_info.key != &expected_state_pda {
        return Err(IntelError::InvalidPda.into());
    }

    // Anti-manipulation guard: single-epoch weight shift <= 500 bps per weight.
    validate_weight_shift(&state.weights_bps, &new_weights_bps)?;

    let new_mae_bps = compute_ema_mae_bps(
        state.mae_bps,
        state.observations_count,
        predicted_apy_bps,
        realized_apy_bps,
    )?;

    state.mae_bps = new_mae_bps;
    state.observations_count = state
        .observations_count
        .checked_add(1)
        .ok_or(IntelError::MathOverflow)?;
    state.policy_epoch = state
        .policy_epoch
        .checked_add(1)
        .ok_or(IntelError::MathOverflow)?;
    state.regime_code = new_regime_code;
    state.weights_bps = new_weights_bps;
    state.policy_hash = new_policy_hash;
    state.last_updated_slot = Clock::get()?.slot;
    state.protocol_fee_bps = PROTOCOL_FEE_BPS;

    let mut data = state_pda_info.try_borrow_mut_data()?;
    state.pack(&mut data)?;
    Ok(())
}

fn process_assert_strategy_guard(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    max_staleness_slots: u64,
    min_apy_bps: u32,
    max_risk_tier: u8,
) -> ProgramResult {
    let account_iter = &mut accounts.iter();
    let state_pda_info = next_account_info(account_iter)?;
    let strategy_pda_info = next_account_info(account_iter)?;

    if state_pda_info.owner != program_id || strategy_pda_info.owner != program_id {
        return Err(IntelError::InvalidAccountOwner.into());
    }

    let state = IntelEngineState::unpack(&state_pda_info.try_borrow_data()?)?;
    // Hard zero-fee invariant enforced on every user 1-click guard execution.
    if state.protocol_fee_bps != PROTOCOL_FEE_BPS {
        return Err(IntelError::NonZeroProtocolFee.into());
    }
    let state_authority = Pubkey::new_from_array(state.authority);
    let (expected_state_pda, _) = IntelEngineState::derive_pda(&state_authority, program_id);
    if state_pda_info.key != &expected_state_pda {
        return Err(IntelError::InvalidPda.into());
    }

    let strategy = StrategyRecord::unpack(&strategy_pda_info.try_borrow_data()?)?;
    // Bind StrategyRecord cryptographically to this validated IntelEngineState PDA.
    let (expected_strategy_pda, _) = StrategyRecord::derive_pda(
        state_pda_info.key,
        &strategy.strategy_key_hash,
        program_id,
    );
    if strategy_pda_info.key != &expected_strategy_pda {
        return Err(IntelError::InvalidPda.into());
    }

    // Defense in depth: re-verify stored strategy math & 250% cap.
    verify_apr_apy_consistency(
        strategy.apr_bps,
        strategy.apy_bps,
        strategy.compounding_periods,
    )?;

    if !strategy.one_click_enabled {
        return Err(IntelError::OneClickDisabled.into());
    }

    let current_slot = Clock::get()?.slot;
    let age_slots = current_slot
        .checked_sub(strategy.updated_slot)
        .ok_or(IntelError::StaleStrategySnapshot)?;
    if age_slots > max_staleness_slots {
        return Err(IntelError::StaleStrategySnapshot.into());
    }

    if strategy.apy_bps < min_apy_bps {
        return Err(IntelError::ApyBelowMinimum.into());
    }

    if strategy.risk_tier > max_risk_tier {
        return Err(IntelError::RiskTierExceedsMaximum.into());
    }

    Ok(())
}
