import React, { useState, useEffect, useRef } from 'react';
import { getContributionStatus, initiateMpesaContribution, recordContribution } from '../../api/contributionsApi';
import { authClient } from '../../utils/authClient';

export default function RecordPaymentModal({ isOpen, onClose, daoId, onSuccess }: any) {
  const [members, setMembers] = useState<any[]>([]);
  const [memberId, setMemberId] = useState<string>('');
  const [amountKES, setAmountKES] = useState<string>('');
  const [method, setMethod] = useState<string>('M-Pesa');
  const [requestStk, setRequestStk] = useState(false);
  const [directToTreasury, setDirectToTreasury] = useState(false);
  const [daoTreasuryAddress, setDaoTreasuryAddress] = useState<string | null>(null);
  const [kotaniAvailable, setKotaniAvailable] = useState(false);
  const [mpesaCode, setMpesaCode] = useState<string>('');
  const [note, setNote] = useState<string>('');
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [contributorName, setContributorName] = useState<string>('');
  const [contributorPhone, setContributorPhone] = useState<string>('');
  const [purpose, setPurpose] = useState<string>('monthly');
  const [cycle, setCycle] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [paymentPhase, setPaymentPhase] = useState<'idle' | 'initiating' | 'pending' | 'confirmed' | 'failed'>('idle');
  const [paymentDetails, setPaymentDetails] = useState<any>(null);
  const pollingRef = useRef<number | null>(null);
  const [idempotencyKey] = useState<string>(() =>
    `dao-contribution:${daoId}:${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`}`
  );

  useEffect(() => {
    if (!isOpen) return;
    (async () => {
      try {
        const [membersRes, daoRes, rampRes] = await Promise.all([
          authClient.fetch(`/api/v1/daos/${daoId}/members`),
          authClient.fetch(`/api/v1/daos/${daoId}`),
          authClient.fetch('/api/v1/wallets/self-custody-ramps/availability').catch(() => null),
        ]);
        if (membersRes.ok) {
          const j = await membersRes.json();
          setMembers(j.data || []);
          if ((j.data || []).length) setMemberId((j.data || [])[0].userId || '');
        }
        if (daoRes.ok) {
          const d = await daoRes.json();
          const daoObj = d?.data ?? d;
          const addr = daoObj?.treasuryAddress || daoObj?.treasuryContractAddress || null;
          setDaoTreasuryAddress(typeof addr === 'string' && /^0x[a-fA-F0-9]{40}$/.test(addr) ? addr : null);
        }
        if (rampRes?.ok) {
          const r = await rampRes.json();
          setKotaniAvailable(Boolean(r?.data?.enabled));
        }
      } catch (e) {
        // ignore
      }
    })();
  }, [isOpen, daoId]);

  useEffect(() => {
    if (!isOpen || paymentPhase !== 'pending' || !paymentDetails?.contributionId) return;
    let stopped = false;
    const poll = async () => {
      try {
        const contribution = await getContributionStatus(daoId, paymentDetails.contributionId);
        if (stopped) return;
        const paymentStatus = contribution?.paymentStatus;
        if (paymentStatus === 'confirmed') {
          setPaymentPhase('confirmed');
          setSuccessMsg('Payment confirmed by the provider. The contribution ledger is up to date.');
          onSuccess?.({ ...paymentDetails, contribution });
          if (pollingRef.current) window.clearInterval(pollingRef.current);
        } else if (paymentStatus === 'failed') {
          setPaymentPhase('failed');
          setError('The provider reported that payment was not completed.');
          if (pollingRef.current) window.clearInterval(pollingRef.current);
        }
      } catch {
        // Keep polling; transient status errors should not invent a final provider state.
      }
    };
    pollingRef.current = window.setInterval(poll, 5000);
    poll();
    return () => {
      stopped = true;
      if (pollingRef.current) window.clearInterval(pollingRef.current);
      pollingRef.current = null;
    };
  }, [isOpen, paymentPhase, paymentDetails?.contributionId, daoId, onSuccess]);

  if (!isOpen) return null;

  const submit = async () => {
    setLoading(true);
    setError(null);
    try {
      if (!memberId) { setError('Select a member'); setLoading(false); return; }
      if (!amountKES || Number(amountKES) <= 0) { setError('Enter amount'); setLoading(false); return; }

      if (method === 'M-Pesa' && directToTreasury && daoTreasuryAddress) {
        if (!contributorPhone.trim()) {
          setError('Enter an M-Pesa phone number (+254...) for direct Chama Treasury settlement');
          setLoading(false);
          return;
        }
        setPaymentPhase('initiating');
        const quote = await authClient.post<any>('/api/v1/wallets/self-custody-ramps/onramp/quote', {
          chain: 'CELO',
          token: 'CUSD',
          phoneNumber: contributorPhone.trim(),
          walletAddress: daoTreasuryAddress,
          fiatAmount: String(Number(amountKES)),
          daoId,
          purpose,
          cycle: cycle || undefined,
          contributorId: memberId,
        });
        const referenceId = quote?.data?.referenceId ?? quote?.referenceId;
        if (!referenceId) throw new Error('Unable to create KotaniPay self-custody quote');
        const initiated = await authClient.post<any>(`/api/v1/wallets/self-custody-ramps/${referenceId}/initiate`, {});
        setPaymentDetails({ reference: referenceId, treasuryAddress: daoTreasuryAddress, ...(initiated?.data ?? {}) });
        setPaymentPhase('pending');
        setSuccessMsg(`M-Pesa prompt sent. Settling cUSD directly to Chama Treasury (${daoTreasuryAddress.slice(0, 8)}...).`);
        setLoading(false);
        return;
      }

      const payload = {
        memberId, 
        amountKES: Number(amountKES), 
        currency: 'KES',
        paymentMethod: method,
        mpesaRef: mpesaCode || undefined,
        note,
        contributorName: contributorName || undefined,
        contributorPhone: contributorPhone || undefined,
        purpose,
        cycle: cycle || undefined,
        idempotencyKey
      };
      setPaymentPhase(method === 'M-Pesa' && requestStk ? 'initiating' : 'idle');
      const j = method === 'M-Pesa' && requestStk
        ? await initiateMpesaContribution(daoId, payload)
        : await recordContribution(daoId, payload);
      if (method === 'M-Pesa' && requestStk) {
        setPaymentDetails(j);
        setPaymentPhase('pending');
        setSuccessMsg('Payment prompt initiated. Provider confirmation is pending.');
        setLoading(false);
        return;
      }
      onSuccess?.(j);
      // if user attached a receipt file, upload it
      if (receiptFile && j?.paymentId) {
        try {
          const form = new FormData();
          form.append('receipt', receiptFile);
          const up = await authClient.fetch(`/api/v1/daos/${daoId}/treasury/contributions/${j.paymentId}/receipt`, { method: 'POST', body: form });
          if (!up.ok) {
            const uj = await up.json().catch(() => ({}));
            console.warn('Receipt upload failed', uj);
          }
        } catch (e) {
          console.warn('Receipt upload network error', e);
        }
      }
      const sel = members.find(m => m.userId === memberId);
      const name = sel?.userName || sel?.userEmail || 'member';
      setSuccessMsg(`✓ Payment recorded. Waiting for a community treasurer to approve it for ${name}.`);
      // keep modal open briefly so user sees confirmation
      setLoading(false);
      setTimeout(() => {
        onClose?.();
      }, 2000);
    } catch (e: any) {
      setPaymentPhase('idle');
      setError(e?.message || 'Payment request failed');
    } finally { setLoading(false); }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center">
      <div className="bg-slate-900 rounded-xl p-6 w-full max-w-md">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold">Record Payment</h3>
          <button onClick={onClose} className="text-slate-400">✕</button>
        </div>

        <div className="space-y-3">
          <div>
            <label htmlFor="memberSelect" className="text-xs text-slate-400">Member</label>
            <select id="memberSelect" aria-label="Select member" value={memberId} onChange={(e) => setMemberId(e.target.value)} className="w-full mt-1 p-2 bg-slate-800 rounded text-white">
              {members.map(m => (
                <option key={m.userId} value={m.userId}>{m.userName || m.userEmail || m.userId}</option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="amountInput" className="text-xs text-slate-400">Amount (KES)</label>
            <input id="amountInput" type="number" inputMode="numeric" min="1" placeholder="0"
              value={amountKES} onChange={(e) => setAmountKES(e.target.value)} className="w-full mt-1 p-2 bg-slate-800 rounded text-white" />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-xs text-slate-400">Contributor Name (Optional)</label>
              <input value={contributorName} onChange={(e) => setContributorName(e.target.value)} className="w-full mt-1 p-2 bg-slate-800 rounded text-white" placeholder="e.g. John Doe" />
            </div>
            <div>
              <label className="text-xs text-slate-400">Phone (Optional)</label>
              <input value={contributorPhone} onChange={(e) => setContributorPhone(e.target.value)} className="w-full mt-1 p-2 bg-slate-800 rounded text-white" placeholder="e.g. 254..." />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-xs text-slate-400">Purpose</label>
              <select value={purpose} onChange={(e) => setPurpose(e.target.value)} className="w-full mt-1 p-2 bg-slate-800 rounded text-white">
                <option value="monthly">Monthly Contribution</option>
                <option value="fine">Late Fine</option>
                <option value="loan_repayment">Loan Repayment</option>
                <option value="other">Other</option>
              </select>
            </div>
            <div>
              <label className="text-xs text-slate-400">Cycle (Optional)</label>
              <input value={cycle} onChange={(e) => setCycle(e.target.value)} className="w-full mt-1 p-2 bg-slate-800 rounded text-white" placeholder="e.g. 2026-06" />
            </div>
          </div>

          <div>
            <label className="text-xs text-slate-400">Method</label>
            <div className="mt-1 flex gap-2" role="radiogroup" aria-label="Payment method">
              <label className="inline-flex items-center gap-2"><input name="paymentMethod" type="radio" checked={method==='M-Pesa'} onChange={() => setMethod('M-Pesa')} /> M-Pesa</label>
              <label className="inline-flex items-center gap-2"><input name="paymentMethod" type="radio" checked={method==='Cash'} onChange={() => setMethod('Cash')} /> Cash</label>
              <label className="inline-flex items-center gap-2"><input name="paymentMethod" type="radio" checked={method==='Bank'} onChange={() => setMethod('Bank')} /> Bank</label>
            </div>
          </div>

          {method === 'M-Pesa' && daoTreasuryAddress && (
            <label className="inline-flex items-center gap-2 text-xs text-emerald-300">
              <input
                type="checkbox"
                checked={directToTreasury}
                onChange={(e) => {
                  setDirectToTreasury(e.target.checked);
                  if (e.target.checked) setRequestStk(false);
                }}
              />
              Settle directly to Chama Treasury ({daoTreasuryAddress.slice(0, 6)}...{daoTreasuryAddress.slice(-4)})
              {!kotaniAvailable && ' — KotaniPay ramp setup required'}
            </label>
          )}
          {method === 'M-Pesa' && !directToTreasury && (
            <>
              <label className="inline-flex items-center gap-2 text-sm">
                <input type="checkbox" checked={requestStk} onChange={(e) => setRequestStk(e.target.checked)} />
                Send an M-Pesa STK payment prompt
              </label>
              {!requestStk && (
                <div>
                  <label className="text-xs text-slate-400">M-Pesa Code (KES till / STK code)</label>
                  <input value={mpesaCode} onChange={(e) => setMpesaCode(e.target.value.toUpperCase())} className="w-full mt-1 p-2 bg-slate-800 rounded text-white" placeholder="e.g., ABC123XYZ" />
                </div>
              )}
            </>
          )}

          <div>
            <label className="text-xs text-slate-400">Note (optional)</label>
            <input value={note} onChange={(e) => setNote(e.target.value)} className="w-full mt-1 p-2 bg-slate-800 rounded text-white" maxLength={100} />
          </div>

          <div>
            <label className="text-xs text-slate-400">Receipt (optional)</label>
            <input id="receiptFileInput" type="file" accept="image/*,application/pdf" onChange={(e) => setReceiptFile(e.target.files ? e.target.files[0] : null)} className="w-full mt-1 text-sm text-slate-400" />
            {receiptFile && <div className="text-xs text-slate-300 mt-1">Selected: {receiptFile.name}</div>}
          </div>

          {error && <div className="text-red-400 text-sm">{error}</div>}
          {successMsg && <div className="text-green-400 text-sm">{successMsg}</div>}

          {paymentPhase !== 'idle' && (
            <div className="rounded-lg border border-slate-700 bg-slate-950/50 p-3 space-y-2" aria-live="polite">
              <div className="text-sm font-medium text-white">
                {paymentPhase === 'initiating' && '1. Sending payment request'}
                {paymentPhase === 'pending' && '2. Waiting for provider confirmation'}
                {paymentPhase === 'confirmed' && '3. Provider confirmed'}
                {paymentPhase === 'failed' && 'Payment not completed'}
              </div>
              {paymentDetails?.reference && (
                <div className="text-xs text-slate-300 break-all">Reference: {paymentDetails.reference}</div>
              )}
              {paymentDetails?.checkoutRequestId && (
                <div className="text-xs text-slate-300 break-all">Provider request: {paymentDetails.checkoutRequestId}</div>
              )}
              {paymentPhase === 'pending' && (
                <div className="text-xs text-slate-400">
                  Approval on this phone or provider prompt does not make it safe to refresh or submit this payment again.
                </div>
              )}
            </div>
          )}

          <div className="flex gap-2 justify-end">
            <button onClick={onClose} className="min-h-11 px-3 py-2 bg-slate-700 rounded">Cancel</button>
            <button onClick={submit} className="min-h-11 px-3 py-2 bg-blue-600 rounded" disabled={loading || paymentPhase === 'pending' || paymentPhase === 'confirmed'}>
              {loading ? (requestStk ? 'Sending prompt...' : 'Recording...') : (requestStk ? 'Send M-Pesa prompt' : 'Record Payment')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
