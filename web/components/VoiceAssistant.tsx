'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import clsx from 'clsx';
import { Mic, MicOff, Send, Sparkles, Trash2, Volume2, VolumeX, X, Bot } from 'lucide-react';
import { toast } from 'sonner';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/lib/auth';
import { api, ApiError } from '@/lib/api';
import { exactTime, fullName } from '@/lib/format';
import { EXAMPLES, SALES_PERIOD, VOICE_PAGES, inlineDetails, nameScore, normalize, parseChoice, parseCommand, periodLabel, periodRange, splitSteps, spokenEmail, spokenName, spokenPhone, type Command, type Period } from '@/lib/voice';
import { Spinner } from './ui';

interface Msg { from: 'you' | 'bot'; text: string; lines?: string[] }
interface Lead { id: number; firstName: string; lastName?: string | null; email?: string | null }
interface Template { id: number; name: string; subject: string }
interface AgentApproval { id: string; method: string; path: string; body: unknown; summary: string }
interface AgentReply { sessionId: string; text: string[]; actions: Array<{ type: 'navigate'; path: string }>; pending: AgentApproval | null }
interface Choice { id: number; name: string }
type Step = 'name' | 'email' | 'phone' | 'role' | 'product' | 'source' | 'confirm';
/** A task the assistant does for you by asking one question at a time (create a user, add a lead). */
interface Flow { kind: 'flow'; task: 'user' | 'lead'; step: Step; data: Record<string, any>; lists: { role?: Choice[]; product?: Choice[]; source?: Choice[] } }
type Pending =
  | { kind: 'send'; template: Template; lead: Lead }
  | { kind: 'choose'; template: Template; leads: Lead[] }
  /** "which Krishna?" before opening a lead's page; `rest` = the steps the user said after this one. */
  | { kind: 'pick'; leads: Lead[]; rest: string[] }
  | Flow;
/** What the steps of one sentence share: the page that is open now and the leads found last. */
interface StepCtx { path: string; leads: Lead[] | null; name: string | null }
const AGENT_EXAMPLES = ['How many enquiries came today?', 'Who paid this week and how much?', 'Create user Ravi, email ravi@gmail.com, role Sales Executive', 'Send the welcome template to Meena', 'Which Project 3 leads need a follow-up today?'];
const ORDER: Record<Flow['task'], Step[]> = { user: ['name', 'email', 'role', 'confirm'], lead: ['name', 'phone', 'product', 'source', 'confirm'] };

// The browser's own speech recognition (Chrome, Edge, Safari). No key or cost needed.
const getRecognition = (): any => (typeof window === 'undefined' ? null : (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition ?? null);

export function VoiceAssistant() {
  const { user, can, canAny, canPage } = useAuth();
  const qc = useQueryClient();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const [busy, setBusy] = useState(false);
  const [speak, setSpeak] = useState(true);
  const [text, setText] = useState('');
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  const recRef = useRef<any>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const speakRef = useRef(speak);
  const supported = !!getRecognition();
  speakRef.current = speak;
  // Hands-free: the microphone stays on and every sentence is run as a command.
  const [handsFree, setHandsFreeState] = useState(false);
  const handsFreeRef = useRef(false);
  const speakingRef = useRef(false);
  const runRef = useRef<(s: string) => Promise<void>>(async () => {});
  const setHandsFree = (v: boolean) => { handsFreeRef.current = v; setHandsFreeState(v); };

  const setPend = (p: Pending | null) => { pendingRef.current = p; setPending(p); };
  const ctxRef = useRef<StepCtx>({ path: '/', leads: null, name: null });
  /** While several steps run, their answers are spoken once at the end (so the mic never hears the assistant). */
  const batchRef = useRef<{ spoken: string[]; listen: boolean } | null>(null);
  /** Opens a page and remembers it, so the next step ("apply today filter") knows where we are. */
  const go = (href: string) => { ctxRef.current.path = href; router.push(href); };

  // The real AI agent (Claude) is used when the server has an AI key; otherwise only the basic commands work.
  const agentStatus = useQuery({ queryKey: ['agent-status'], queryFn: () => api.get('/agent/status').then((r) => r.data as { enabled: boolean }), staleTime: 60_000 });
  const agentOn = !!agentStatus.data?.enabled;
  const sessionRef = useRef<string | undefined>(undefined);
  const [approval, setApprovalState] = useState<AgentApproval | null>(null);
  const approvalRef = useRef<AgentApproval | null>(null);
  const setApproval = (a: AgentApproval | null) => { approvalRef.current = a; setApprovalState(a); };
  useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight }); }, [msgs, interim, pending]);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (!boxRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);

  /** Stops the current recognition without its "ended" handler starting a new one. */
  function detach() {
    const old = recRef.current;
    if (!old) return;
    old.onend = null; old.onerror = null; old.onresult = null; old.onstart = null;
    try { old.abort(); } catch { /* ignore */ }
    recRef.current = null;
  }
  const stopListening = useCallback(() => {
    handsFreeRef.current = false; setHandsFreeState(false);
    detach();
    setListening(false); setInterim('');
  }, []);
  useEffect(() => () => { handsFreeRef.current = false; try { recRef.current?.abort(); window.speechSynthesis?.cancel(); } catch { /* ignore */ } }, []);

  const startListening = useCallback(() => {
    const SR = getRecognition();
    if (!SR) return;
    detach();
    const rec = new SR();
    rec.lang = 'en-IN';
    rec.interimResults = true;
    rec.continuous = false;
    rec.onstart = () => setListening(true);
    rec.onend = () => {
      setListening(false); setInterim('');
      // Chrome ends a session after a short silence: in hands-free mode start again (not while the assistant is talking).
      if (recRef.current === rec && handsFreeRef.current && !speakingRef.current) setTimeout(() => { if (handsFreeRef.current && !speakingRef.current) startListening(); }, 250);
    };
    rec.onerror = (e: any) => {
      setListening(false);
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        handsFreeRef.current = false; setHandsFreeState(false);
        say('The microphone is blocked. Allow the microphone in the browser address bar, or type the command.');
      } else if (e.error === 'no-speech' && !handsFreeRef.current) say('I did not hear anything. Tap the mic and try again.');
    };
    rec.onresult = (e: any) => {
      let finalText = ''; let partial = '';
      for (let i = e.resultIndex; i < e.results.length; i++) (e.results[i].isFinal ? (finalText += e.results[i][0].transcript) : (partial += e.results[i][0].transcript));
      setInterim(partial);
      if (finalText.trim()) { setInterim(''); void runRef.current(finalText.trim()); }
    };
    recRef.current = rec;
    try { rec.start(); } catch { /* already started */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The assistant answers in writing and (if sound is on) aloud. If it asked a question, it listens for the answer. */
  function say(text: string, listenAfter = false, quiet = false, lines?: string[], spoken?: string) {
    setMsgs((m) => [...m, { from: 'bot', text, lines }]);
    const b = batchRef.current;
    if (b) { if (!quiet) b.spoken.push(spoken ?? text); b.listen ||= listenAfter; return; }
    speakOut(quiet ? null : spoken ?? text, listenAfter);
  }

  /** Says the text aloud (if sound is on), then listens again when needed. */
  function speakOut(text: string | null, listenAfter: boolean) {
    const ss = typeof window !== 'undefined' ? window.speechSynthesis : null;
    const again = (listenAfter || handsFreeRef.current) && supported;
    if (speakRef.current && ss && text) {
      ss.cancel();
      // The microphone is paused while the assistant talks, so it does not hear itself.
      if (handsFreeRef.current) { speakingRef.current = true; detach(); setListening(false); }
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-IN';
      const done = () => { speakingRef.current = false; if (again) startListening(); };
      u.onend = done; u.onerror = done;
      ss.speak(u);
    } else if (again && !listening) startListening();
  }

  const startHandsFree = () => {
    window.speechSynthesis?.cancel();
    setHandsFree(true);
    say('Hands-free is on. Just tell me what to open.');
  };

  const allowedPage = (p: (typeof VOICE_PAGES)[number]) => (!p.perm || canAny(...p.perm)) && (!p.page || canPage(p.page));

  async function run(input: string) {
    const said = input.trim();
    if (!said) return;
    setMsgs((m) => [...m, { from: 'you', text: said }]);
    setText('');
    if (/^(stop listening|stop hands free|turn off (the )?(mic|microphone|hands free|voice))\b/i.test(said)) {
      stopListening(); setMsgs((m) => [...m, { from: 'bot', text: 'Stopped listening.' }]); return;
    }
    if (agentOn) { await agentRun(said); return; }
    setBusy(true);
    try {
      const p = pendingRef.current;
      // Answering a question the assistant asked.
      if (p?.kind === 'choose') {
        const n = parseChoice(said, p.leads.length);
        if (n) { askConfirm(p.template, p.leads[n - 1]); return; }
        const c = parseCommand(said);
        if (c.type === 'no') { setPend(null); say('Okay, cancelled.'); return; }
        say('Please say the number, like "first" or "second", or tap a name.', true);
        return;
      }
      if (p?.kind === 'flow') { await flowAnswer(p, said); return; }
      if (p?.kind === 'send') {
        const c = parseCommand(said);
        if (c.type === 'yes') { await sendNow(p); return; }
        if (c.type === 'no') { setPend(null); say('Okay, I did not send it.'); return; }
        setPend(null); // anything else = a new command
      }
      if (p?.kind === 'pick') {
        const n = parseChoice(said, p.leads.length);
        const byName = p.leads.filter((l) => nameScore(said, fullName(l)) === 1);
        if (n || byName.length === 1) { await pickLead(p, n ? p.leads[n - 1] : byName[0]); return; }
        if (parseCommand(said).type === 'no') { setPend(null); say('Okay, cancelled.'); return; }
        setPend(null); // anything else = a new command
      }
      await runSteps(splitSteps(said));
    } catch (err) {
      batchRef.current = null;
      say((err as ApiError).message || 'Something went wrong. Please try again.');
    } finally { setBusy(false); }
  }

  /** Runs "open leads and go into krishna and open his details" one step after another, each on the page the last one opened. */
  async function runSteps(steps: string[], keepPath = false) {
    if (!keepPath) ctxRef.current.path = window.location.pathname + window.location.search;
    if (steps.length < 2) { if (steps[0]) await handle(parseCommand(steps[0])); return; }
    batchRef.current = { spoken: [], listen: false };
    try {
      for (let i = 0; i < steps.length; i++) {
        await handle(parseCommand(steps[i]));
        const p = pendingRef.current;
        if (p) { if (p.kind === 'pick') setPend({ ...p, rest: steps.slice(i + 1) }); break; } // a question was asked: wait for the answer
      }
    } finally {
      const b = batchRef.current;
      batchRef.current = null;
      if (b) speakOut(b.spoken.join(' ') || null, b.listen);
    }
  }

  /** Puts the period on a page link: Sales, Money and Dashboard use ?period=, the leads list uses from/to. */
  function withPeriod(path: string, when: Period): { href: string } | { error: string } {
    const [base, qs] = path.split('?');
    const sp = new URLSearchParams(qs ?? '');
    if (base === '/sales' || base === '/sales/money' || base === '/') {
      const p = SALES_PERIOD[when];
      if (!p) return { error: `This page can show today, this month, last month or this year, but not ${periodLabel[when]}.` };
      if (p === 'month') sp.delete('period'); else sp.set('period', p);
    } else if (base === '/leads') {
      const r = periodRange(when);
      sp.set('from', r.from.toISOString()); sp.set('to', r.to.toISOString()); sp.delete('page'); sp.delete('viewId');
    } else return { error: 'This page has no date filter. You can filter the leads list, Sales, Money or the Dashboard by date.' };
    const s = sp.toString();
    return { href: s ? `${base}?${s}` : base };
  }

  async function openDetail(c: Extract<Command, { type: 'detail' }>) {
    if (!can('leads:view')) { say('You do not have access to leads.'); return; }
    const ctx = ctxRef.current;
    let name = c.query ?? ctx.name;
    let leads: Lead[] | null = null;
    if (c.query) leads = (await api.get('/leads', { q: c.query, limit: 5 })).data;
    else if (ctx.leads) leads = ctx.leads;
    else {
      // a search is open on the screen ("/leads?q=krishna"): use it
      const q = new URLSearchParams(ctx.path.split('?')[1] ?? '').get('q');
      if (q) { name = q; leads = (await api.get('/leads', { q, limit: 5 })).data; }
    }
    if (!leads) { say('Which lead? Say the name, like "open Ravi details".', true); return; }
    if (!leads.length) { say(`I could not find a lead named ${name}.`, false, handsFreeRef.current); return; }
    if (c.pick) { const l = leads[c.pick - 1]; if (!l) { say(`I found only ${leads.length}. Say a number up to ${leads.length}.`, true); return; } openLead(l); return; }
    const exact = name ? leads.filter((l) => nameScore(name!, fullName(l)) === 1) : [];
    const pool = exact.length ? exact : leads;
    if (pool.length === 1) { openLead(pool[0]); return; }
    ctx.leads = pool;
    setPend({ kind: 'pick', leads: pool.slice(0, 5), rest: [] });
    say(`I found ${pool.length} leads${name ? ` for ${name}` : ''}: ${pool.slice(0, 5).map((l, i) => `${i + 1}, ${fullName(l)}`).join('. ')}. Which one?`, true);
  }

  function openLead(l: Lead) {
    if (pendingRef.current?.kind === 'pick') setPend(null);
    ctxRef.current.leads = [l];
    go(`/leads/${l.id}`);
    say(`Opening ${fullName(l)}.`);
  }

  /** The user answered "which one?": open that lead, then carry on with the steps they said after it. */
  async function pickLead(p: Extract<Pending, { kind: 'pick' }>, l: Lead) {
    setPend(null);
    openLead(l);
    if (p.rest.length) await runSteps(p.rest, true);
  }

  async function handle(c: Command) {
    switch (c.type) {
      case 'yes': case 'no': say('There is nothing waiting for an answer.'); return;
      case 'help': say('You can say several things at once, like: open sales and apply today filter, or open leads and find Krishna and open his details. You can also say: open leads, how many enquiries today, who paid today, bookings this month, site visits today, show today enquiries, find a name, open email templates, send a template to a lead, create user, or add lead. I ask questions for anything missing, and I always ask before I send or create.'); return;
      case 'unknown': say('Sorry, I did not understand. You can say a page name, like "sales" or "email templates", or a lead name, or "how many enquiries today".', false, handsFreeRef.current); return;
      case 'navigate': {
        const page = VOICE_PAGES.find((p) => p.href === c.href)!;
        if (!allowedPage(page)) { say(`You do not have access to ${c.label}.`); return; }
        ctxRef.current.leads = null; ctxRef.current.name = null;
        if (c.when) {
          const f = withPeriod(c.href, c.when);
          if ('error' in f) { go(c.href); say(`Opening ${c.label}. ${f.error}`); return; }
          go(f.href); say(`Opening ${c.label} for ${periodLabel[c.when]}.`); return;
        }
        go(c.href); say(`Opening ${c.label}.`); return;
      }
      case 'filter': {
        const f = withPeriod(ctxRef.current.path, c.when);
        if ('error' in f) { say(f.error); return; }
        go(f.href); say(`Showing ${periodLabel[c.when]}.`); return;
      }
      case 'detail': return openDetail(c);
      case 'find': {
        if (!can('leads:view')) { say('You do not have access to leads.'); return; }
        const r = await api.get('/leads', { q: c.query, limit: 5 });
        const total = r.meta?.total ?? r.data?.length ?? 0;
        if (!total) { say(`I could not find any lead named ${c.query}. Say the name again, or say "help".`, false, handsFreeRef.current); return; }
        ctxRef.current.leads = r.data; ctxRef.current.name = c.query; // for "open his details" next
        go(`/leads?q=${encodeURIComponent(c.query)}`); say(`Found ${total} ${total === 1 ? 'lead' : 'leads'} for ${c.query}. Showing them.`); return;
      }
      case 'leads': return showLeads(c);
      case 'count': return showLeads(c, true);
      case 'report': return report(c);
      case 'send': return startSend(c.template, c.person);
      case 'create_user': return startFlow('user', c.rest);
      case 'create_lead': return startFlow('lead', c.rest);
    }
  }

  async function showLeads(c: { when: Parameters<typeof periodRange>[0] | null; product: string | null }, countOnly = false) {
    if (!can('leads:view')) { say('You do not have access to leads.'); return; }
    const qs = new URLSearchParams();
    let label = 'Showing leads';
    if (c.when) { const r = periodRange(c.when); qs.set('from', r.from.toISOString()); qs.set('to', r.to.toISOString()); label += ` received ${periodLabel[c.when]}`; }
    if (c.product) {
      const products: any[] = (await api.get('/services', { active: 'true' })).data;
      const best = products.map((p) => ({ p, s: Math.max(nameScore(c.product!, p.name), nameScore(`project ${c.product}`, p.name) * 0.99) })).sort((a, b) => b.s - a.s)[0];
      if (!best || best.s < 0.99) { say(`I could not find a product called ${c.product}. Products are: ${products.map((p) => p.name).join(', ') || 'none yet'}.`); return; }
      qs.set('service', String(best.p.id)); label += ` for ${best.p.name}`;
    }
    if (countOnly) {
      const r = await api.get('/leads', { ...Object.fromEntries(qs), limit: 1 });
      const total = r.meta?.total ?? 0;
      go(`/leads?${qs.toString()}`);
      say(`${total} ${total === 1 ? 'enquiry' : 'enquiries'}${c.when ? ' ' + periodLabel[c.when] : ' in total'}${qs.get('service') ? label.slice(label.indexOf(' for ')) : ''}.`);
      return;
    }
    go(`/leads?${qs.toString()}`); say(`${label}.`);
  }

  async function startSend(templateWords: string, person: string) {
    if (!canAny('emails:send')) { say('You are not allowed to send emails.'); return; }
    const templates: Template[] = ((await api.get('/email-templates')).data as any[]).filter((t) => t.isActive !== 0 && t.isActive !== false);
    const scored = templates.map((t) => ({ t, s: nameScore(templateWords, t.name) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
    if (!scored.length) { say(`I could not find an email template called ${templateWords || '(no name)'}. Templates: ${templates.map((t) => t.name).join(', ') || 'none'}.`); return; }
    if (scored.length > 1 && scored[0].s === scored[1].s && scored[0].s < 1) { say(`More than one template matches "${templateWords}": ${scored.slice(0, 3).map((x) => x.t.name).join(', ')}. Please say the full name.`); return; }
    const template = scored[0].t;
    const leads: Lead[] = ((await api.get('/leads', { q: person, limit: 5 })).data as any[]);
    if (!leads.length) { say(`I could not find a lead named ${person}.`); return; }
    const exact = leads.filter((l) => nameScore(person, fullName(l)) === 1);
    const pool = exact.length ? exact : leads;
    if (pool.length > 1) {
      setPend({ kind: 'choose', template, leads: pool.slice(0, 5) });
      say(`I found ${pool.length} leads: ${pool.slice(0, 5).map((l, i) => `${i + 1}, ${fullName(l)}`).join('. ')}. Which one?`, true);
      return;
    }
    askConfirm(template, pool[0]);
  }

  function askConfirm(template: Template, lead: Lead) {
    if (!lead.email) { setPend(null); say(`${fullName(lead)} has no email address, so I cannot send.`); return; }
    setPend({ kind: 'send', template, lead });
    say(`Send the ${template.name} template to ${fullName(lead)}, at ${lead.email}? Say yes to send, or no to cancel.`, true);
  }

  async function sendNow(p: Extract<Pending, { kind: 'send' }>) {
    setPend(null);
    await api.post('/emails/send', { entityType: 'lead', entityId: p.lead.id, templateId: p.template.id });
    toast.success(`Email sent to ${fullName(p.lead)}`);
    say(`Done. The ${p.template.name} email was sent to ${fullName(p.lead)}.`);
  }


  // ------------------------------------------------------------------ tasks done by asking questions
  const best = (words: string, list: Choice[] = []) => {
    // all spoken words must be in the name; an exact name wins over a longer name ("admin" = Admin, not Super Admin)
    const w = normalize(words);
    const s = list.map((x) => ({ x, s: Math.max(nameScore(words, x.name), nameScore('project ' + words, x.name) * 0.99) + (normalize(x.name) === w ? 1 : 0) - normalize(x.name).split(' ').length * 0.001 })).sort((a, b) => b.s - a.s)[0];
    return s && s.s >= 0.99 ? s.x : null;
  };

  async function startFlow(task: Flow['task'], rest: string) {
    if (task === 'user' && !can('users:manage')) { say('You are not allowed to create users.'); return; }
    if (task === 'lead' && !can('leads:create')) { say('You are not allowed to add leads.'); return; }
    const lists: Flow['lists'] = {};
    if (task === 'user') {
      const roles: Choice[] = (await api.get('/roles')).data;
      lists.role = roles.filter((r) => r.name !== 'Super Admin' || user?.role.name === 'Super Admin');
    } else {
      lists.product = (await api.get('/services', { active: 'true' })).data;
      lists.source = (await api.get('/lead-sources')).data;
    }
    const d = inlineDetails(rest);
    const data: Record<string, any> = {};
    if (d.name) data.name = d.name;
    if (d.email) data.email = d.email;
    if (d.phone) data.phone = d.phone;
    const r = d.roleWords && best(d.roleWords, lists.role); if (r) data.role = r;
    const p = d.productWords && best(d.productWords, lists.product); if (p) data.product = p;
    flowNext({ kind: 'flow', task, step: 'name', data, lists });
  }

  /** Goes to the first thing still missing and asks for it. */
  function flowNext(f: Flow) {
    const step = ORDER[f.task].find((s) => s === 'confirm' || f.data[s] === undefined)!;
    setPend({ ...f, step });
    const names = (l?: Choice[]) => (l ?? []).map((x) => x.name).join(', ');
    const who = f.task === 'user' ? 'new user' : 'lead';
    const q: Record<Step, string> = {
      name: `What is the ${who}'s name?`,
      email: 'What is their email? Say it like: ravi at gmail dot com. Or type it.',
      phone: 'What is the phone number?',
      role: `Which role? ${names(f.lists.role)}.`,
      product: `Which product? ${names(f.lists.product)}.`,
      source: `How did they find us? ${names(f.lists.source)}.`,
      confirm: f.task === 'user'
        ? `Create user ${f.data.name}, email ${f.data.email}, role ${f.data.role?.name}? They will get a 6-digit code by email to set their own password. Say yes to create, or no to cancel.`
        : `Add lead ${f.data.name}, phone ${f.data.phone}, product ${f.data.product?.name}, source ${f.data.source?.name}${f.data.email ? ', email ' + f.data.email : ''}? Say yes to add, or no to cancel.`,
    };
    say(q[step], true);
  }

  async function flowAnswer(f: Flow, said: string) {
    if (/^(cancel|stop|never mind|nevermind|abort|forget it|leave it)\b/i.test(said)) { setPend(null); say('Okay, cancelled. Nothing was created.'); return; }
    const set = (k: string, v: any) => flowNext({ ...f, data: { ...f.data, [k]: v } });
    const again = (msg: string) => say(msg, true);
    switch (f.step) {
      case 'name': { const n = spokenName(said); if (n.length < 2) return again('I did not get the name. Please say it again.'); return set('name', n); }
      case 'email': { const e = spokenEmail(said); if (!e) return again('I could not understand that email. Say it like ravi at gmail dot com, or type it.'); return set('email', e); }
      case 'phone': { const p = spokenPhone(said); if (!p) return again('I need the phone number, at least 7 digits. Say it again.'); return set('phone', p); }
      case 'role': case 'product': case 'source': {
        const list = f.lists[f.step] ?? [];
        const n = best(said, list) ?? (() => { const i = parseChoice(said, list.length); return i ? list[i - 1] : null; })();
        if (!n) return again(`I did not find that. Choose one: ${list.map((x) => x.name).join(', ')}.`);
        return set(f.step, n);
      }
      case 'confirm': {
        const c = parseCommand(said);
        if (c.type === 'yes') return flowRun(f);
        if (c.type === 'no') { setPend(null); say('Okay, cancelled. Nothing was created.'); return; }
        return again('Please say yes to go ahead, or no to cancel.');
      }
    }
  }

  async function flowRun(f: Flow) {
    const d = f.data;
    try {
      if (f.task === 'user') {
        await api.post('/users', { name: d.name, email: d.email, roleId: d.role.id });
        setPend(null); qc.invalidateQueries(); router.push('/settings/users');
        toast.success('User created');
        say(`Done. User ${d.name} was created as ${d.role.name}. A code was emailed to ${d.email} so they can set their password.`);
      } else {
        const [firstName, ...rest] = String(d.name).split(' ');
        const res = await api.post('/leads', { firstName, lastName: rest.join(' ') || undefined, email: d.email || undefined, phone: d.phone, countryCode: 'IN', sourceId: d.source.id, serviceId: d.product.id, priority: 'medium' });
        setPend(null); qc.invalidateQueries(); router.push(`/leads/${res.data.id}`);
        toast.success('Lead created');
        say(`Done. Lead ${d.name} was added to ${d.product.name}.`);
      }
    } catch (err) {
      const e = err as ApiError;
      if (e.code === 'EMAIL_TAKEN') { setPend({ ...f, step: 'email', data: { ...d, email: undefined } }); say('A user with that email already exists. What other email should I use?', true); return; }
      if (e.code === 'DUPLICATE_LEAD') { setPend(null); say('This lead already exists with the same phone or email, so I did not add it again.'); return; }
      setPend(null); say(e.message || 'I could not do that.');
    }
  }

  // ------------------------------------------------------------------ answers from the real data (money, bookings, visits, follow-ups)
  const rupees = (n: number) => '\u20B9' + Math.round(n).toLocaleString('en-IN');
  const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  async function report(c: Extract<Command, { type: 'report' }>) {
    if (!can('leads:view')) { say('You do not have access to this information.'); return; }
    const q: Record<string, any> = { tzOffset: new Date().getTimezoneOffset() };
    const label = c.when ? periodLabel[c.when] : 'this month';
    if (c.when) { const r = periodRange(c.when); q.from = ymd(r.from); q.to = ymd(r.to); }
    let forProduct = '';
    if (c.product) {
      const products: Choice[] = (await api.get('/services', { active: 'true' })).data;
      const p = best(c.product, products);
      if (!p) { say(`I could not find a product called ${c.product}. Products are: ${products.map((x) => x.name).join(', ') || 'none yet'}.`); return; }
      q.serviceId = p.id; forProduct = ` for ${p.name}`;
    }
    if (c.topic === 'payments') {
      const rows: any[] = (await api.get('/payments', q)).data;
      if (!rows.length) { say(`No payments ${c.when ? label : 'this month'}${forProduct}.`); return; }
      const members = new Set(rows.map((r) => r.leadId)).size;
      const hasMoney = rows.every((r) => typeof r.amount === 'number');
      const total = rows.reduce((a, r) => a + (r.amount ?? 0), 0);
      say(`${c.when ? label[0].toUpperCase() + label.slice(1) : 'This month'}${forProduct}: ${members} ${members === 1 ? 'member' : 'members'} paid${hasMoney ? `, total ${rupees(total)}` : ''}.`, false, false,
        rows.slice(0, 15).map((r) => `${fullName(r)} \u2013 ${hasMoney ? rupees(r.amount) + ' ' : ''}(${[r.productName, r.mode].filter(Boolean).join(', ')})`));
      return;
    }
    const s = (await api.get('/sales/summary', q)).data.cards;
    if (c.topic === 'bookings') {
      const today = c.when === 'today';
      const n = today ? s.bookingsToday : s.bookings;
      const v = today ? s.valueToday : s.value;
      say(`${n} ${n === 1 ? 'booking' : 'bookings'} ${c.when ? label : 'this month'}${forProduct}${typeof v === 'number' ? `, worth ${rupees(v)}` : ''}.`);
      return;
    }
    if (c.topic === 'pending') {
      if (typeof s.pending !== 'number') { say('Your role cannot see money amounts.'); return; }
      say(`${rupees(s.pending)} is still to be collected${forProduct}. ${s.partPaid} ${s.partPaid === 1 ? 'booking is' : 'bookings are'} part paid and ${s.fullyPaid} fully paid.`);
      return;
    }
    if (c.topic === 'visits') {
      const rows: any[] = (await api.get('/sales/summary', q)).data.upcomingVisits ?? [];
      say(`${s.siteVisitsToday} ${s.siteVisitsToday === 1 ? 'site visit is' : 'site visits are'} planned today. ${s.siteVisitsDone} done ${c.when ? label : 'this month'}. ${rows.length} coming up.`, false, false,
        rows.slice(0, 10).map((v) => `${fullName(v)} \u2013 ${exactTime(v.dueAt)}${v.productName ? ', ' + v.productName : ''} (${v.assignedToName})`));
      return;
    }
    // follow-ups
    let due: number | null = null; let lines: string[] = [];
    if (can('dashboard:view')) {
      const o = (await api.get('/dashboard/overview', q)).data;
      due = o.followUpsDueToday;
      lines = (o.followUps ?? []).slice(0, 10).map((f: any) => `${fullName(f)} \u2013 ${exactTime(f.dueAt)}${f.productName ? ', ' + f.productName : ''}`);
    }
    say(`${due !== null ? `${due} follow-up${due === 1 ? '' : 's'} due today, ` : ''}${s.overdueFollowUps} overdue.`, false, false, lines);
  }
  // ------------------------------------------------------------------ the AI agent (Claude, on the server)
  const shortForSpeech = (t: string) => { const plain = t.replace(/[*#_`]/g, '').replace(/\s*\n+\s*/g, '. '); return plain.length > 380 ? plain.slice(0, 380).replace(/\s+\S*$/, '') + '. And more on the screen.' : plain; };

  function showAgentReply(r: AgentReply) {
    sessionRef.current = r.sessionId;
    r.text.forEach((t, i) => say(t, false, false, undefined, shortForSpeech(t)));
    // when the agent did several steps, the user ends on the last page it opened
    const lastPage = r.actions.filter((a) => a.type === 'navigate').pop();
    if (lastPage) router.push(lastPage.path);
    if (r.pending) {
      setApproval(r.pending);
      say(`Please confirm: ${r.pending.summary} Say yes to do it, or no to cancel.`, true);
    } else setApproval(null);
    if (r.actions.length || r.pending) qc.invalidateQueries();
  }

  async function agentRun(said: string) {
    // a question is waiting: "yes" / "no" answers it (a button does the same)
    if (approvalRef.current) {
      const c = parseCommand(said);
      if (c.type === 'yes') { await agentDecide(true); return; }
      if (c.type === 'no') { await agentDecide(false); return; }
      say('First press Approve or Cancel above, or say yes or no.', true);
      return;
    }
    setBusy(true);
    try {
      const r = await api.post('/agent/chat', { sessionId: sessionRef.current, message: said, tzOffset: new Date().getTimezoneOffset() });
      showAgentReply(r.data as AgentReply);
    } catch (err) {
      say((err as ApiError).message || 'The AI agent had a problem. Please try again.', false, handsFreeRef.current);
    } finally { setBusy(false); }
  }

  async function agentDecide(approve: boolean) {
    const a = approvalRef.current;
    if (!a || !sessionRef.current) return;
    setApproval(null);
    if (!approve) setMsgs((m) => [...m, { from: 'you', text: 'Cancel' }]);
    setBusy(true);
    try {
      const r = await api.post('/agent/decision', { sessionId: sessionRef.current, approvalId: a.id, approve });
      showAgentReply(r.data as AgentReply);
    } catch (err) {
      say((err as ApiError).message || 'The AI agent had a problem. Please try again.');
    } finally { setBusy(false); }
  }

  /** Clears the whole conversation (screen and the agent's memory of it). */
  function clearChat() {
    window.speechSynthesis?.cancel();
    const sid = sessionRef.current;
    sessionRef.current = undefined;
    setMsgs([]); setApproval(null); setPend(null); setInterim(''); setText('');
    if (sid) void api.post('/agent/clear', { sessionId: sid }).catch(() => undefined);
  }

  runRef.current = run;
  const toggleMic = () => { if (handsFree || listening) stopListening(); else { window.speechSynthesis?.cancel(); startListening(); } };
  const live = listening || handsFree;

  return (
    <div ref={boxRef} className="relative">
      <button className={clsx('relative mr-1 flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-sm font-semibold transition-colors', live ? 'border-danger text-danger' : 'border-accent/40 bg-accent-soft text-accent hover:bg-accent/15')}
        onClick={() => setOpen(!open)} aria-label="Voice assistant" aria-expanded={open} title={handsFree ? 'AI voice assistant: hands-free is on' : 'AI voice assistant'}>
        <Sparkles className="h-4 w-4" /><span>AI</span>
        {live && <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 animate-pulse rounded-full bg-danger" />}
      </button>
      {open && (
        <div className="card absolute right-0 z-40 mt-1 flex max-h-[34rem] w-[22rem] flex-col shadow-pop sm:w-[26rem]" role="dialog" aria-label="Voice assistant">
          <div className="flex items-center justify-between border-b border-line px-3 py-2">
            <span className="flex items-center gap-1.5 font-semibold"><Bot className="h-4 w-4 text-accent" /> {agentOn ? 'AI Agent' : 'Voice assistant'}</span>
            <div className="flex items-center gap-1">
              <button disabled={!supported} onClick={() => (handsFree ? stopListening() : startHandsFree())} aria-pressed={handsFree}
                className={clsx('rounded-full px-2.5 py-1 text-xs font-medium disabled:opacity-40', handsFree ? 'bg-danger text-white' : 'border border-line hover:bg-subtle')}
                title="Keep the microphone on, so you only speak">
                {handsFree ? 'Hands-free: ON' : 'Hands-free'}
              </button>
              <button className="btn-ghost flex items-center gap-1 px-1.5 py-1 text-xs" onClick={clearChat} aria-label="Clear chat" title="Clear the whole chat" disabled={!msgs.length && !approval}>
                <Trash2 className="h-4 w-4" /> Clear
              </button>
              <button className="btn-ghost p-1" onClick={() => { setSpeak(!speak); window.speechSynthesis?.cancel(); }} aria-label={speak ? 'Turn voice reply off' : 'Turn voice reply on'} title={speak ? 'Voice reply: on' : 'Voice reply: off'}>
                {speak ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
              </button>
              <button className="btn-ghost p-1" onClick={() => setOpen(false)} aria-label="Close"><X className="h-4 w-4" /></button>
            </div>
          </div>

          <div ref={logRef} className="min-h-[8rem] flex-1 space-y-2 overflow-y-auto p-3 text-sm">
            {msgs.length === 0 && (
              <div className="text-muted">
                <p>{agentOn ? 'Ask me anything about your CRM, in your own words. I look at the data and do the work. Anything that changes data waits for your Approve. You can type, or use the microphone. Try:' : 'Tap the microphone and speak. Try:'}</p>
                {agentStatus.isSuccess && !agentOn && <p className="mt-2 rounded border border-line bg-subtle p-2 text-xs">The AI Agent is not switched on yet (the server needs an AI key). Basic voice commands work meanwhile.</p>}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {(agentOn ? AGENT_EXAMPLES : EXAMPLES).map((x) => <button key={x} className="rounded-full border border-line px-2.5 py-1 text-xs hover:bg-subtle" onClick={() => void run(x)}>{x}</button>)}
                </div>
                {!supported && <p className="mt-3 text-danger">This browser has no speech recognition. Use Chrome or Edge, or type the command below.</p>}
              </div>
            )}
            {msgs.map((m, i) => (
              <div key={i} className={clsx('max-w-[90%] whitespace-pre-wrap rounded-lg px-3 py-1.5', m.from === 'you' ? 'ml-auto bg-accent text-white' : 'bg-subtle')}>{m.text}{m.lines && m.lines.length > 0 && <ul className="mt-1.5 space-y-0.5 border-t border-line pt-1.5 text-xs">{m.lines.map((l, j) => <li key={j}>{l}</li>)}</ul>}</div>
            ))}
            {interim && <div className="ml-auto max-w-[90%] rounded-lg bg-accent/60 px-3 py-1.5 text-white">{interim}…</div>}
            {busy && <div className="text-muted"><Spinner /></div>}
            {approval && (
              <div className="rounded-lg border border-accent/50 bg-accent-soft/40 p-3">
                <div className="text-xs font-semibold uppercase tracking-wide text-accent">Please approve</div>
                <p className="mt-1 whitespace-pre-wrap">{approval.summary}</p>
                <details className="mt-1 text-xs text-muted">
                  <summary className="cursor-pointer">Details</summary>
                  <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-surface p-2">{approval.method} {approval.path}{approval.body ? '\n' + JSON.stringify(approval.body, null, 2) : ''}</pre>
                </details>
                <div className="mt-2 flex gap-2">
                  <button className="btn-primary flex-1" onClick={() => void agentDecide(true)} disabled={busy}>Approve</button>
                  <button className="btn flex-1" onClick={() => void agentDecide(false)} disabled={busy}>Cancel</button>
                </div>
              </div>
            )}
            {pending?.kind === 'choose' && (
              <div className="space-y-1">
                {pending.leads.map((l, i) => (
                  <button key={l.id} className="block w-full rounded border border-line px-3 py-1.5 text-left hover:bg-subtle" onClick={() => askConfirm(pending.template, l)}>
                    {i + 1}. {fullName(l)} <span className="text-xs text-muted">{l.email ?? 'no email'}</span>
                  </button>
                ))}
              </div>
            )}
            {pending?.kind === 'pick' && (
              <div className="space-y-1">
                {pending.leads.map((l, i) => (
                  <button key={l.id} className="block w-full rounded border border-line px-3 py-1.5 text-left hover:bg-subtle" onClick={() => void pickLead(pending, l)}>
                    {i + 1}. {fullName(l)} <span className="text-xs text-muted">{l.email ?? ''}</span>
                  </button>
                ))}
              </div>
            )}
            {pending?.kind === 'flow' && (
              <div className="space-y-2">
                {(pending.step === 'role' || pending.step === 'product' || pending.step === 'source') && (
                  <div className="flex flex-wrap gap-1.5">
                    {(pending.lists[pending.step] ?? []).map((x) => <button key={x.id} className="rounded-full border border-line px-2.5 py-1 text-xs hover:bg-subtle" onClick={() => void run(x.name)}>{x.name}</button>)}
                  </div>
                )}
                {pending.step === 'confirm' && (
                  <div className="flex gap-2">
                    <button className="btn-primary flex-1" onClick={() => void run('yes')}>{pending.task === 'user' ? 'Yes, create user' : 'Yes, add lead'}</button>
                    <button className="btn flex-1" onClick={() => void run('no')}>Cancel</button>
                  </div>
                )}
                {pending.step !== 'confirm' && <button className="text-xs text-muted hover:underline" onClick={() => void run('cancel')}>Cancel this</button>}
              </div>
            )}
            {pending?.kind === 'send' && (
              <div className="flex gap-2">
                <button className="btn-primary flex-1" onClick={() => void run('yes')}>Yes, send</button>
                <button className="btn flex-1" onClick={() => void run('no')}>Cancel</button>
              </div>
            )}
          </div>

          <form className="flex items-center gap-2 border-t border-line p-2" onSubmit={(e) => { e.preventDefault(); void run(text); }}>
            <button type="button" onClick={toggleMic} disabled={!supported}
              className={clsx('flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white disabled:opacity-40', listening ? 'animate-pulse bg-danger' : 'bg-accent')}
              aria-label={listening ? 'Stop listening' : 'Start listening'} title={supported ? (listening ? 'Listening… tap to stop' : 'Tap and speak') : 'Speech not supported in this browser'}>
              {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>
            <input className="input" placeholder={agentOn ? 'Ask or tell me what to do…' : '…or type a command'} value={text} onChange={(e) => setText(e.target.value)} aria-label="Type a command" />
            <button type="submit" className="btn-ghost p-1.5" aria-label="Run command" disabled={!text.trim()}><Send className="h-4 w-4" /></button>
          </form>
        </div>
      )}
    </div>
  );
}
