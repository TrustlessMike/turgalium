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
    if input.remaining() != 6 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let mut read = || match input.next_account()? {
        MaybeAccount::Account(account) => Ok(account),
        MaybeAccount::Duplicated(_) => Err(ProgramError::InvalidArgument),
    };
    let accounts = [read()?, read()?, read()?, read()?, read()?, read()?];
    execute(input.program_id()?, &accounts, input.instruction_data()?)
}

#[cfg(target_os = "solana")]
pinocchio::nostd_panic_handler!();
#[cfg(target_os = "solana")]
pinocchio::no_allocator!();

use pinocchio::{
    account_info::AccountInfo,
    instruction::Signer,
    program_error::ProgramError,
    pubkey::{try_find_program_address, Pubkey},
    seeds,
    sysvars::{rent::Rent, Sysvar},
    ProgramResult,
};
use pinocchio_system::instructions::{Allocate, Assign, Transfer};
use pinocchio_token::{
    instructions::{CloseAccount, InitializeAccount3, TransferChecked},
    state::{Mint, TokenAccount},
};

const POSITION: &[u8] = b"tg-position-v2";

fn balance(account: &AccountInfo, mint: &Pubkey, wallet: &Pubkey) -> Result<u64, ProgramError> {
    let token = TokenAccount::from_account_info(account)?;
    if token.mint() != mint
        || token.owner() != wallet
        || !token.is_initialized()
        || token.is_frozen()
        || token.has_delegate()
        || token.has_close_authority()
    {
        return Err(ProgramError::InvalidAccountData);
    }
    Ok(token.amount())
}

/// Each strategy leg is an SPL account owned by the signing wallet. The PDA
/// signs only for account allocation. No program, operator, or investment
/// manager is a delegate, token authority, or withdrawal authority.
pub fn execute(program: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let [wallet, liquid, position, mint, system, token] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !wallet.is_signer()
        || !wallet.is_writable()
        || !liquid.is_writable()
        || !position.is_writable()
    {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if data.len() != 19
        || data[0] != 2
        || !(1..=3).contains(&data[1])
        || !(1..=7).contains(&data[2])
    {
        return Err(ProgramError::InvalidInstructionData);
    }
    if !wallet.is_owned_by(&pinocchio_system::ID)
        || token.key() != &pinocchio_token::ID
        || system.key() != &pinocchio_system::ID
        || liquid.key() == position.key()
    {
        return Err(ProgramError::InvalidArgument);
    }
    let strategy = &data[2..3];
    let (expected, bump) =
        try_find_program_address(&[POSITION, wallet.key(), strategy, mint.key()], program)
            .ok_or(ProgramError::InvalidSeeds)?;
    if position.key() != &expected {
        return Err(ProgramError::InvalidSeeds);
    }
    let decimals = Mint::from_account_info(mint)?.decimals();
    let available = balance(liquid, mint.key(), wallet.key())?;
    let amount = u64::from_le_bytes(
        data[3..11]
            .try_into()
            .map_err(|_| ProgramError::InvalidInstructionData)?,
    );
    let baseline = u64::from_le_bytes(
        data[11..19]
            .try_into()
            .map_err(|_| ProgramError::InvalidInstructionData)?,
    );
    if amount == 0 || (data[1] != 3 && baseline != 0) {
        return Err(ProgramError::InvalidArgument);
    }
    let withdrawal = data[1] == 2;
    let quantity = if data[1] == 3 {
        // Store only the tokens this transaction received from a venue.
        available
            .checked_sub(baseline)
            .filter(|n| *n >= amount)
            .ok_or(ProgramError::InsufficientFunds)?
    } else {
        amount
    };
    if position.is_owned_by(&pinocchio_system::ID) && position.data_is_empty() && !withdrawal {
        // An unsolicited lamport transfer to a deterministic address must not
        // prevent its owner from initializing the position.
        let rent = Rent::get()?.minimum_balance(TokenAccount::LEN);
        if let Some(shortfall) = rent.checked_sub(position.lamports()).filter(|n| *n != 0) {
            Transfer {
                from: wallet,
                to: position,
                lamports: shortfall,
            }
            .invoke()?;
        }
        let bump_seed = [bump];
        let seeds = seeds!(POSITION, wallet.key(), strategy, mint.key(), &bump_seed);
        let signers = [Signer::from(&seeds)];
        Allocate {
            account: position,
            space: TokenAccount::LEN as u64,
        }
        .invoke_signed(&signers)?;
        Assign {
            account: position,
            owner: &pinocchio_token::ID,
        }
        .invoke_signed(&signers)?;
        InitializeAccount3 {
            account: position,
            mint,
            owner: wallet.key(),
        }
        .invoke()?;
    }
    let held = balance(position, mint.key(), wallet.key())?;
    let (from, to) = if withdrawal {
        (position, liquid)
    } else {
        (liquid, position)
    };
    TransferChecked {
        from,
        mint,
        to,
        authority: wallet,
        amount: quantity,
        decimals,
    }
    .invoke()?;
    if withdrawal && quantity == held {
        CloseAccount {
            account: position,
            destination: wallet,
            authority: wallet,
        }
        .invoke()?;
    }
    Ok(())
}
