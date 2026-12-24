import { readFileSync } from 'node:fs';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode, useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';
import SigningConfirmationModal from '../components/SigningConfirmationModal.jsx';
import { confirmAndSign } from '../lib/signing/signingGate.js';
import { freelancer, releaseRequest, signingWallet, V2_CONTRACT } from './helpers/signingFixtures.js';

const settle = (promise) => {
  const outcome = {};
  promise.then((value) => { outcome.value = value; }, (error) => { outcome.error = error; });
  return outcome;
};
const ask = async (wallet = signingWallet({ isPractice: true })) => {
  let outcome;
  await act(async () => { outcome = settle(confirmAndSign({ ...releaseRequest(), wallet })); });
  return outcome;
};
const press = (name) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

describe('Signing confirmation screen', () => {
  it('shows network, action, amount, both sides and the fee before anything is signed', async () => {
    render(<StrictMode><SigningConfirmationModal /></StrictMode>);
    const sign = vi.fn(signingWallet().sign);
    const outcome = await ask(signingWallet({ isPractice: true, sign, name: 'Practice wallet' }));

    const dialog = screen.getByRole('dialog', { name: 'Release payment to the freelancer' });
    expect(dialog).toHaveTextContent('Stellar Testnet');
    expect(screen.getByTestId('signing-amount')).toHaveTextContent('5 XLM');
    expect(screen.getByTestId('signing-parties')).toHaveTextContent(V2_CONTRACT);
    expect(screen.getByTestId('signing-parties')).toHaveTextContent(freelancer.publicKey());
    expect(screen.getByTestId('signing-details')).toHaveTextContent('Up to 0.0559154 XLM');
    expect(sign).not.toHaveBeenCalled();

    await press('Continue and sign');
    await waitFor(() => expect(outcome.value?.signatures).toHaveLength(1));
    expect(sign).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each([
    ['Cancel', () => press('Cancel')],
    ['the close button', () => press('Cancel signing')],
    ['Escape', () => act(async () => { fireEvent.keyDown(document.body, { key: 'Escape' }); })],
  ])('%s signs nothing', async (_name, dismiss) => {
    render(<SigningConfirmationModal />);
    const sign = vi.fn();
    const outcome = await ask(signingWallet({ sign }));
    await dismiss();
    expect(outcome.error).toMatchObject({ code: 'SIGNING_CANCELLED', notSent: true });
    expect(sign).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('waits for a real wallet, allows cancelling meanwhile, and signs once', async () => {
    render(<SigningConfirmationModal />);
    const cancel = vi.fn();
    const sign = vi.fn(() => new Promise(() => {}));
    const outcome = await ask(signingWallet({ sign, cancel, name: 'Varial Wallet (formerly Freighter)' }));
    await press('Continue in Varial Wallet');
    expect(screen.getByRole('button', { name: 'Waiting…' })).toBeDisabled();
    expect(screen.getByText(/Waiting for Varial Wallet/)).toBeInTheDocument();
    await press('Cancel');
    expect(outcome.error).toMatchObject({ code: 'SIGNING_CANCELLED' });
    expect(sign).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('is the only dialog while open: Escape closes just this one, and scrolling and focus come back', async () => {
    const closeRelease = vi.fn();
    const ReleaseDialog = () => {
      useEffect(() => {
        const onKeyDown = (event) => { if (event.key === 'Escape') closeRelease(); };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
      }, []);
      return (
        <div className="gp-modal-backdrop" role="dialog" aria-label="Milestone Release Confirmation">
          <input aria-label="Type CONFIRM" defaultValue="CONFIRM" />
        </div>
      );
    };
    render(<><ReleaseDialog /><SigningConfirmationModal /></>);
    const typed = screen.getByLabelText('Type CONFIRM');
    typed.focus();
    document.body.style.overflow = 'auto';

    await ask();
    expect(document.body.dataset.signingOpen).toBe('true');
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.activeElement).toBe(screen.getByRole('dialog', { name: 'Release payment to the freelancer' }));

    await act(async () => { fireEvent.keyDown(document.body, { key: 'Escape' }); });
    expect(closeRelease).not.toHaveBeenCalled();
    expect(document.body.dataset.signingOpen).toBeUndefined();
    expect(document.body.style.overflow).toBe('auto');
    expect(document.activeElement).toBe(typed);
    expect(typed).toHaveValue('CONFIRM');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(closeRelease).toHaveBeenCalledTimes(1);
    document.body.style.overflow = '';

    const css = readFileSync('src/styles/components.css', 'utf8');
    expect(css).toMatch(/body\[data-signing-open\] \.gp-modal-backdrop:not\(\.gp-signing-backdrop\)[\s\S]*?display: none;/);
  });

  it('keeps Tab inside the dialog', async () => {
    render(<><button type="button">Outside</button><SigningConfirmationModal /></>);
    await ask();
    const last = screen.getByRole('button', { name: 'Continue and sign' });
    const first = screen.getByRole('button', { name: 'Cancel signing' });
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
    await press('Cancel');
  });

  it('cancels a pending request when the app unmounts it, and refuses new ones', async () => {
    const { unmount } = render(<SigningConfirmationModal />);
    const outcome = await ask();
    await act(async () => unmount());
    expect(outcome.error).toMatchObject({ code: 'SIGNING_CANCELLED' });
    expect((await ask()).error).toMatchObject({ code: 'SIGNING_SCREEN_MISSING' });
  });
});
