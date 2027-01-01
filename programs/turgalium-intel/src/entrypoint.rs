#![cfg_attr(target_os = "solana", no_std)]

// The host library retains the analytics and fixtures. Only the wallet-authorized
// instructions below can be dispatched by the deployed program.
#[cfg(not(target_os = "solana"))]
#[path = "lib.rs"]
mod model;
#[cfg(not(target_os = "solana"))]
pub use model::*;

#[cfg(all(target_os = "solana", not(feature = "no-entrypoint")))]
pinocchio::lazy_program_entrypoint!(dispatch);

#[cfg(all(target_os = "solana", not(feature = "no-entrypoint")))]
fn dispatch(mut input: pinocchio::entrypoint::lazy::InstructionContext) -> ProgramResult {
    use pinocchio::entrypoint::lazy::MaybeAccount;
    if input.remaining() != 3 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let mut read = || match input.next_account()? {
        MaybeAccount::Account(account) => Ok(account),
        MaybeAccount::Duplicated(_) => Err(ProgramError::InvalidArgument),
    };
    let accounts = [read()?, read()?, read()?];
    execute(input.program_id()?, &accounts, input.instruction_data()?)
}

#[cfg(target_os = "solana")]
pinocchio::nostd_panic_handler!();
#[cfg(target_os = "solana")]
pinocchio::no_allocator!();

use pinocchio::{
    account_info::AccountInfo,
    program_error::ProgramError,
    pubkey::Pubkey,
    sysvars::{clock::Clock, Sysvar},
    ProgramResult,
};
use pinocchio_token::state::TokenAccount;

/// One signed transaction brackets a venue instruction with the same limits.
/// All quantities are token base units. Wrapping / unwrapping SOL happens outside
/// the checks, so fees and ATA rent can never be mistaken for trade proceeds.
pub fn execute(_: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let [wallet, source, destination] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !wallet.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if data.len() != 42 || data[0] != 2 || data[1] > 1 || source.key() == destination.key() {
        return Err(ProgramError::InvalidInstructionData);
    }
    let u64_at = |offset: usize| -> Result<u64, ProgramError> {
        Ok(u64::from_le_bytes(
            data.get(offset..offset + 8)
                .ok_or(ProgramError::InvalidInstructionData)?
                .try_into()
                .map_err(|_| ProgramError::InvalidInstructionData)?,
        ))
    };
    let expires = u64_at(2)?;
    let before_in = u64_at(10)?;
    let before_out = u64_at(18)?;
    let max_debit = u64_at(26)?;
    let min_credit = u64_at(34)?;
    let slot = Clock::get()?.slot;
    if expires < slot
        || expires - slot > 300
        || min_credit == 0
        || max_debit == 0
        || before_in < max_debit
    {
        return Err(ProgramError::InvalidArgument);
    }
    let input = TokenAccount::from_account_info(source)?;
    let output = TokenAccount::from_account_info(destination)?;
    for a in [&*input, &*output] {
        if a.owner() != wallet.key()
            || !a.is_initialized()
            || a.is_frozen()
            || a.has_delegate()
            || a.has_close_authority()
        {
            return Err(ProgramError::InvalidAccountData);
        }
    }
    let valid = if data[1] == 0 {
        input.amount() == before_in && output.amount() == before_out
    } else {
        input.amount() >= before_in - max_debit
            && input.amount() < before_in
            && output
                .amount()
                .checked_sub(before_out)
                .is_some_and(|delta| delta >= min_credit)
    };
    if !valid {
        return Err(ProgramError::Custom(7101));
    }
    Ok(())
}
