'use client';

import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FileText, Home, MapPin, Printer } from 'lucide-react';
import { invoiceHtml } from '@/lib/invoice';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useAppSettings, useServices } from '@/lib/hooks';
import { money, shortDate } from '@/lib/format';
import { Badge, Button, Card, Field, Modal } from './ui';
import { FollowUpDialog } from './dialogs';

const today = () => new Date().toLocaleDateString('en-CA');
const errMsg = (e: unknown) => (e as ApiError)?.message ?? 'Something went wrong';

/** Record that a plot / villa was booked for this lead. */
export function BookingDialog({ lead, open, onClose }: { lead: any; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const products = useServices();
  const [f, setF] = useState({ serviceId: '', unitNo: '', totalPrice: '', bookingAmount: '', bookingDate: today(), notes: '', paymentMode: 'bank', paymentReference: '' });
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const serviceId = f.serviceId || (lead.serviceId ? String(lead.serviceId) : '');
  const save = useMutation({
    mutationFn: () => api.post('/bookings', {
      leadId: lead.id, serviceId: serviceId ? Number(serviceId) : null, unitNo: f.unitNo, totalPrice: Number(f.totalPrice),
      bookingAmount: f.bookingAmount ? Number(f.bookingAmount) : 0, bookingDate: f.bookingDate, notes: f.notes || null,
      paymentMode: f.paymentMode, paymentReference: f.paymentReference || null,
    }),
    onSuccess: () => { toast.success('Booking saved'); qc.invalidateQueries(); onClose(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <Modal open={open} onClose={onClose} title="Book a unit"
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><Button className="btn-primary" loading={save.isPending} disabled={!f.unitNo.trim() || !Number(f.totalPrice)} onClick={() => save.mutate()}>Save booking</Button></>}>
      <div className="space-y-3">
        <Field label="Product"><select className="input" value={serviceId} onChange={set('serviceId')}><option value="">—</option>{products.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
        <Field label="Plot / villa number" required><input className="input" value={f.unitNo} onChange={set('unitNo')} placeholder="e.g. V-12" /></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Total price (₹)" required hint={Number(f.totalPrice) ? money(f.totalPrice) : undefined}><input className="input" type="number" min={0} value={f.totalPrice} onChange={set('totalPrice')} /></Field>
          <Field label="Booking amount paid (₹)" hint={Number(f.bookingAmount) ? money(f.bookingAmount) : undefined}><input className="input" type="number" min={0} value={f.bookingAmount} onChange={set('bookingAmount')} /></Field>
        </div>
        {Number(f.bookingAmount) > 0 && (
          <div className="grid grid-cols-2 gap-2">
            <Field label="Paid by"><select className="input" value={f.paymentMode} onChange={set('paymentMode')}>{MODES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
            <Field label="Receipt / cheque / UTR number"><input className="input" value={f.paymentReference} onChange={set('paymentReference')} /></Field>
          </div>
        )}
        <Field label="Booking date"><input className="input" type="date" value={f.bookingDate} onChange={set('bookingDate')} /></Field>
        <Field label="Notes"><textarea className="input min-h-[60px]" value={f.notes} onChange={set('notes')} /></Field>
      </div>
    </Modal>
  );
}

const MODES: Array<[string, string]> = [['bank', 'Bank transfer'], ['upi', 'UPI'], ['cheque', 'Cheque'], ['cash', 'Cash'], ['other', 'Other']];

/** Shows one invoice and prints it (the print window also offers "Save as PDF"). */
function InvoiceDialog({ html, onClose }: { html: string | null; onClose: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  return (
    <Modal open={!!html} onClose={onClose} title="Invoice" wide
      footer={<><button className="btn-secondary" onClick={onClose}>Back</button><button className="btn-primary" onClick={() => frame.current?.contentWindow?.print()}><Printer className="h-4 w-4" /> Print / Save as PDF</button></>}>
      {/* no scripts run inside the frame; same-origin is only needed so this window can print it */}
      {html && <iframe ref={frame} title="Invoice" sandbox="allow-same-origin allow-modals" srcDoc={html} className="h-[55vh] w-full rounded-md border border-line bg-white" />}
    </Modal>
  );
}

/** Money received against one booking: total, paid, balance, history and a new entry. */
export function PaymentDialog({ bookingId, onClose }: { bookingId: number | null; onClose: () => void }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const [f, setF] = useState({ amount: '', paidOn: today(), mode: 'bank', reference: '' });
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const q = useQuery({ queryKey: ['payments', bookingId], enabled: !!bookingId, queryFn: () => api.get(`/bookings/${bookingId}/payments`).then((r) => r.data) });
  const b = q.data?.booking;
  const save = useMutation({
    mutationFn: () => api.post(`/bookings/${bookingId}/payments`, { amount: Number(f.amount), paidOn: f.paidOn, mode: f.mode, reference: f.reference || null }),
    onSuccess: () => { toast.success('Payment saved'); setF({ ...f, amount: '', reference: '' }); qc.invalidateQueries(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const remove = useMutation({
    mutationFn: (id: number) => api.del(`/bookings/${bookingId}/payments/${id}`),
    onSuccess: () => { toast.success('Payment removed'); qc.invalidateQueries(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const amount = Number(f.amount);
  const canAdd = can('leads:convert') && b?.status === 'booked' && b.balance > 0;
  const settings = useAppSettings();
  const [invoice, setInvoice] = useState<string | null>(null);
  const payments: any[] = q.data?.payments ?? [];
  const paidUpTo = (i: number) => payments.slice(0, i + 1).reduce((a, p) => a + Number(p.amount), 0);
  const openInvoice = (p: any, i: number) => setInvoice(invoiceHtml({
    company: settings.data?.company ?? {}, booking: b, payment: p, installment: i + 1, paidUpToHere: paidUpTo(i), modeLabel: MODES.find(([v]) => v === p.mode)?.[1] ?? p.mode,
  }));
  return (
    <>
    <InvoiceDialog html={bookingId ? invoice : null} onClose={() => setInvoice(null)} />
    <Modal open={!!bookingId && !invoice} onClose={onClose} title={`Payments – ${b?.unitNo ?? ''}`} wide
      footer={<><button className="btn-secondary" onClick={onClose}>Close</button>
        {canAdd && <Button className="btn-primary" loading={save.isPending} disabled={!(amount > 0) || amount > b.balance} onClick={() => save.mutate()}>Save payment</Button>}</>}>
      {!b ? <p className="text-sm text-muted">{q.error ? errMsg(q.error) : 'Loading…'}</p> : (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-md bg-subtle p-2"><div className="text-xs text-muted">Total price</div><div className="font-semibold">{money(b.totalPrice)}</div></div>
            <div className="rounded-md bg-ok-soft p-2"><div className="text-xs text-muted">Paid</div><div className="font-semibold text-ok">{money(b.paid)}</div></div>
            <div className="rounded-md bg-warn-soft p-2"><div className="text-xs text-muted">Balance to pay</div><div className="font-semibold text-warn">{money(b.balance)}</div></div>
          </div>

          {canAdd && (
            <div className="space-y-2 rounded-md border border-line p-3">
              <div className="text-sm font-semibold">Add a payment</div>
              <div className="grid gap-2 sm:grid-cols-2">
                <Field label="Amount received now (₹)" required hint={amount ? money(amount) : undefined} error={amount > b.balance ? `Only ${money(b.balance)} is left` : undefined}>
                  <input className="input" type="number" min={0} value={f.amount} onChange={set('amount')} />
                </Field>
                <Field label="Date"><input className="input" type="date" value={f.paidOn} onChange={set('paidOn')} /></Field>
                <Field label="Paid by"><select className="input" value={f.mode} onChange={set('mode')}>{MODES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
                <Field label="Receipt / cheque / UTR number"><input className="input" value={f.reference} onChange={set('reference')} /></Field>
              </div>
            </div>
          )}
          {b.status === 'booked' && b.balance <= 0 && <p className="rounded-md bg-ok-soft p-2 text-sm text-ok">Fully paid.</p>}

          <div>
            <div className="mb-1 text-sm font-semibold">Payment history – paid {payments.length} {payments.length === 1 ? 'time' : 'times'}</div>
            {payments.length === 0 ? <p className="text-sm text-muted">No payment yet.</p> : (
              <div className="overflow-x-auto"><table className="w-full text-sm">
                <thead><tr className="text-left text-xs uppercase text-muted"><th className="py-1 pr-2">#</th><th>Date</th><th>Paid</th><th>Balance after</th><th>Paid by</th><th></th></tr></thead>
                <tbody>
                  {payments.map((p: any, i: number) => (
                    <tr key={p.id} className="border-t border-line">
                      <td className="py-1.5 pr-2">{i + 1}</td>
                      <td className="whitespace-nowrap">{shortDate(p.paidOn)}</td>
                      <td className="font-medium">{money(p.amount)}</td>
                      <td>{money(b.totalPrice - paidUpTo(i))}</td>
                      <td className="text-muted" title={p.receivedBy ? `Received by ${p.receivedBy}` : undefined}>{MODES.find(([v]) => v === p.mode)?.[1]}{p.reference ? ` · ${p.reference}` : ''}</td>
                      <td className="whitespace-nowrap text-right">
                        <button className="btn-secondary py-1" onClick={() => openInvoice(p, i)}><FileText className="h-3.5 w-3.5" /> Invoice</button>
                        {can('leads:reopen') && <button className="ml-2 text-xs text-danger underline" onClick={() => { if (window.confirm(`Remove the payment of ${money(p.amount)}?`)) remove.mutate(p.id); }}>Remove</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </div>
        </div>
      )}
    </Modal>
    </>
  );
}

export function CancelBookingDialog({ booking, onClose }: { booking: any | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const save = useMutation({
    mutationFn: () => api.post(`/bookings/${booking.id}/cancel`, { reason }),
    onSuccess: () => { toast.success('Booking cancelled'); setReason(''); qc.invalidateQueries(); onClose(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <Modal open={!!booking} onClose={onClose} title={`Cancel booking ${booking?.unitNo ?? ''}`}
      footer={<><button className="btn-secondary" onClick={onClose}>Keep booking</button><Button className="btn-danger" loading={save.isPending} disabled={!reason.trim()} onClick={() => save.mutate()}>Cancel booking</Button></>}>
      <Field label="Why is it cancelled?" required><textarea className="input" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </Modal>
  );
}

/** The Sales box on a lead: schedule a site visit, book a unit, see bookings. */
export function LeadSales({ lead }: { lead: any }) {
  const { can } = useAuth();
  const [visit, setVisit] = useState(false);
  const [book, setBook] = useState(false);
  const [cancel, setCancel] = useState<any>(null);
  const [pay, setPay] = useState<number | null>(null);
  const bookings = useQuery({ queryKey: ['bookings', 'lead', lead.id], queryFn: () => api.get('/bookings', { leadId: lead.id }).then((r) => r.data as any[]) });
  const lost = ['Lost', 'Unqualified', 'Duplicate'].includes(lead.status);
  return (
    <Card title="Sales">
      <div className="space-y-2">
        {bookings.data?.map((b) => (
          <div key={b.id} className="rounded-md border border-line p-2 text-sm">
            <div className="flex items-center justify-between"><strong>{b.unitNo}</strong>{b.status !== 'booked' ? <Badge tone="danger">Cancelled</Badge> : b.totalPrice !== undefined && b.balance <= 0 ? <Badge tone="ok">Fully paid</Badge> : <Badge tone="ok">Booked</Badge>}</div>
            <div className="text-xs text-muted">{b.productName ?? 'No product'} · {shortDate(b.bookingDate)}</div>
            {b.totalPrice !== undefined && <div className="text-xs">Price {money(b.totalPrice)} · paid {money(b.paid)}{b.status === 'booked' && b.balance <= 0 ? <div className="font-semibold text-ok">Paid in full</div> : <div className="font-semibold text-warn">Balance {money(b.balance)}</div>}</div>}
            {b.status === 'booked' && b.totalPrice !== undefined && <button className="btn-secondary mt-1 w-full py-1" onClick={() => setPay(b.id)}>{b.balance > 0 ? 'Payment & invoice' : 'Invoices'}</button>}
            {b.cancelReason && <div className="text-xs text-danger">{b.cancelReason}</div>}
            {b.status === 'booked' && can('leads:reopen') && <button className="mt-1 text-xs text-danger underline" onClick={() => setCancel(b)}>Cancel booking</button>}
          </div>
        ))}
        {!lost && lead.status !== 'Converted' && can('followups:create') && <button className="btn-secondary w-full" onClick={() => setVisit(true)}><MapPin className="h-4 w-4" /> Schedule site visit</button>}
        {!lost && can('leads:convert') && <button className="btn-primary w-full" onClick={() => setBook(true)}><Home className="h-4 w-4" /> {bookings.data?.some((b) => b.status === 'booked') ? 'Book another unit' : 'Book unit'}</button>}
        {lost && <p className="text-xs text-muted">Reopen the lead to plan a visit or a booking.</p>}
      </div>
      <FollowUpDialog entityType="lead" entityId={lead.id} open={visit} onClose={() => setVisit(false)} initialType="site_visit" />
      <BookingDialog lead={lead} open={book} onClose={() => setBook(false)} />
      <CancelBookingDialog booking={cancel} onClose={() => setCancel(null)} />
      <PaymentDialog bookingId={pay} onClose={() => setPay(null)} />
    </Card>
  );
}
