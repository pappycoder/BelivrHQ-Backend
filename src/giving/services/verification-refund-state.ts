/** Flutterwave v3 `completed` acknowledges initiation, not final disbursement. */
export function verificationRefundState(status?: string) {
  if (
    [
      'completed-mpgs',
      'completed-preauth',
      'completed-offline',
      'completed-bank-transfer',
      'completed-momo',
    ].includes(status || '')
  )
    return 'completed';
  if (status === 'completed') return 'submitted';
  if (status === 'processing' || status === 'pending' || status?.startsWith('pending-'))
    return 'pending';
  return 'review';
}
