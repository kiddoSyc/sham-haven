import { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import ChatWindow from './ChatWindow';
import { ArrowLeft, Building2, Check, Clock3, Eye, LayoutDashboard, LogOut, Mail, Plus, RefreshCw, ShieldCheck, X } from 'lucide-react';

type User = { id: string; name: string; email: string; phone?: string | null; role: 'CUSTOMER' | 'AGENT' | 'ADMIN'; adminLevel?: 'SUPER_ADMIN' | 'ADMIN' | 'SUPPORT_ADMIN'; agentProfile?: { verificationStatus: string; agencyName?: string | null; reviewNote?: string | null; level1Status?: string; level2Status?: string; level3Status?: string; trustedAt?: string | null } | null };
type Listing = { id: string; title: string; city: string; state: string; priceNaira: string; status: string; transactionType: string; createdAt: string };
type Enquiry = { id: string; message: string; createdAt: string; customer: { name: string; email: string; phone?: string | null }; property: { title: string } };
type ReviewListing = { id: string; title: string; description: string; propertyType: string; transactionType: string; priceNaira: string; city: string; state: string; area?: string | null; bedrooms?: number | null; images: string[]; coverImageUrl?: string | null; createdAt: string; owner: { name: string; email: string; phone?: string | null; agentProfile?: { verificationStatus: string; agencyName?: string | null; level2Status?: string; level3Status?: string; trustedAt?: string | null } } };
type SavedProperty = { id: string; title: string; city: string; state: string; priceNaira: string; transactionType: string; coverImageUrl?: string | null; area?: string | null };
type Application = { id: string; agencyName?: string | null; registrationNumber?: string | null; status: string; submittedAt: string; applicant: { id: string; name: string; email: string; phone?: string | null }; documentAvailable: boolean };
type Plan = { id: 'STARTER' | 'GROWTH' | 'PREMIUM'; name: string; amountNaira: number; durationDays: number; listingLimit: number; featuredSlots: number };
type Metrics = { users: number; agents: number; pendingAgents: number; publishedListings: number; pendingListings: number; enquiries: number; favorites: number };
const API = (import.meta.env.VITE_API_URL || '/api').replace(/\/$/, '');
async function api(path: string, options: RequestInit = {}) { const r = await fetch(API + path, { ...options, cache: 'no-store', credentials: 'include', headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } }); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || 'Request failed'); return d; }
const money = (v: string | number) => { const value = Number(v); return Number.isFinite(value) && value > 0 ? new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', maximumFractionDigits: 0 }).format(value) : 'Price on request' };
const pretty = (s: string) => s.replaceAll('_', ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());

function AgentDashboard({ user, onBack, onLogout, onVerify, onAddListing }: { user: User; onBack: () => void; onLogout: () => void; onVerify: () => void; onAddListing: () => void }) {
    const [chatList, setChatList] = useState<any[]>([]), [activeChat, setActiveChat] = useState<string | null>(null), [saved, setSaved] = useState<SavedProperty[]>([]), [listings, setListings] = useState<Listing[]>([]), [enquiries, setEnquiries] = useState<Enquiry[]>([]), [applications, setApplications] = useState<Application[]>([]), [reviewListings, setReviewListings] = useState<ReviewListing[]>([]), [plans, setPlans] = useState<Plan[]>([]), [activePlan, setActivePlan] = useState<string | null>(null), [metrics, setMetrics] = useState<Metrics | null>(null), [loading, setLoading] = useState(true), [busy, setBusy] = useState(''), [notice, setNotice] = useState(''), [note, setNote] = useState<Record<string, string>>({});
    const load = useCallback(async () => { setLoading(true); try { if (user.role === 'AGENT') { const [l, e, p, c, ch] = await Promise.all([api('/agent/listings'), api('/agent/enquiries'), api('/agent/billing/plans'), api('/agent/billing/current'), api('/conversations')]); setListings(l); setEnquiries(e); setPlans(p); setActivePlan(c.subscription?.plan || null); setChatList(ch); } else if (user.role === 'CUSTOMER') { const [f, ch] = await Promise.all([api('/customer/favorites'), api('/conversations')]); setSaved(f); setChatList(ch); } else if (user.role === 'ADMIN') { const [a, l, m] = await Promise.all([api('/admin/verifications'), api('/admin/listings/review'), api('/admin/analytics')]); setApplications(a); setReviewListings(l); setMetrics(m); } } catch (e) { setNotice((e as Error).message) } finally { setLoading(false) } }, [user.role]);
    useEffect(() => { void load() }, [load]);
    useEffect(() => { if (user.role === 'AGENT') { api('/customer/favorites').then(setSaved).catch(() => setSaved([])); } }, [user.role]);
    async function review(id: string, decision: 'APPROVED' | 'REJECTED') { const value = note[id] || (decision === 'APPROVED' ? 'Credentials reviewed and approved.' : 'Please contact support for the reason and next steps.'); if (value.trim().length < 5) { setNotice('Please enter a review note of at least five characters.'); return; } setBusy(id); try { await api(`/admin/verifications/${id}/review`, { method: 'POST', body: JSON.stringify({ decision, note: value }) }); setNotice(`Application ${decision.toLowerCase()}.`); await load() } catch (e) { setNotice((e as Error).message) } finally { setBusy('') } }
    async function reviewListing(id: string, decision: 'APPROVED' | 'REJECTED') { const value = note[id] || (decision === 'APPROVED' ? 'Listing details reviewed and approved.' : 'Listing does not meet our listing requirements.'); setBusy(id); try { await api(`/admin/listings/${id}/review`, { method: 'POST', body: JSON.stringify({ decision, note: value }) }); setNotice(`Property ${decision.toLowerCase()}.`); await load() } catch (e) { setNotice((e as Error).message) } finally { setBusy('') } }
    async function changeStatus(id: string, status: string) { setBusy(id); try { await api(`/agent/listings/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) }); setNotice(status === 'PENDING_REVIEW' ? 'Relisting request sent to admin for approval.' : 'Listing status updated.'); await load() } catch (e) { setNotice((e as Error).message) } finally { setBusy('') } }
    async function subscribe(plan: string) { setBusy(plan); try { const result = await api('/agent/billing/checkout', { method: 'POST', body: JSON.stringify({ plan }) }); if (result.authorizationUrl) window.location.assign(result.authorizationUrl); } catch (e) { setNotice((e as Error).message) } finally { setBusy('') } }
    const approved = user.agentProfile?.verificationStatus === 'APPROVED' || user.agentProfile?.level2Status === 'APPROVED';
    // Level 1 submissions intentionally leave the legacy overall status as NOT_SUBMITTED.
    // Derive the visible status from the three-level workflow so pending submissions are not hidden.
    const displayedVerificationStatus = approved
        ? 'APPROVED'
        : ['PENDING', 'UNDER_REVIEW'].includes(user.agentProfile?.level1Status || '')
            ? 'PENDING'
            : user.agentProfile?.verificationStatus || 'NOT_SUBMITTED';
    return <div className="dashboard-shell"><header className="dashboard-top"><button className="dash-back" onClick={onBack}><ArrowLeft size={17} /> Back to marketplace</button><a className="brand" href="#dashboard"><span className="brand-mark">âŒ‚</span><span>Sham<span className="gold">Haven</span><small>FIND. OWN. BELONG.</small></span></a><div className="dash-user"><span>{user.name}</span><button className="icon-btn" title="Sign out" onClick={onLogout}><LogOut size={17} /></button></div></header>
        <div className="dashboard-layout"><aside className="dash-sidebar"><span className="section-kicker">WORKSPACE</span><div className="dash-side-active"><LayoutDashboard size={17} />{user.role === 'ADMIN' ? 'Administration' : user.role === 'AGENT' ? 'Agent overview' : 'My account'}</div><div className="dash-side-muted"><Building2 size={17} /> {user.role === 'ADMIN' ? 'Verification queue' : 'My properties'}</div><div className="dash-side-muted"><Mail size={17} /> {user.role === 'AGENT' ? 'Enquiries' : 'Account activity'}</div><div className="dash-side-foot"><ShieldCheck size={17} /><span>Sham Haven trust & safety<br /><small>Protecting property seekers</small></span></div></aside>
            <main className="dash-main"><div className="dash-heading"><div><span className="section-kicker">{user.role === 'ADMIN' ? 'CONTROL CENTRE' : 'YOUR PROPERTY SPACE'}</span><h1>{user.role === 'ADMIN' ? 'Good evening, Admin.' : `Welcome back, ${user.name.split(' ')[0]}.`}</h1><p>{user.role === 'ADMIN' ? 'Review applications and keep the marketplace trustworthy.' : 'Manage your listings, track enquiries and grow your presence.'}</p></div><div className="dash-heading-actions">{user.role === 'AGENT' && approved && <button className="gold-btn dash-add-property" onClick={onAddListing}><Plus size={16} /> Add property</button>}<button className="dash-refresh" onClick={() => void load()}><RefreshCw size={15} /> Refresh</button></div></div>
                {notice && <div className="dash-notice" role="status">{notice}<button onClick={() => setNotice('')}><X size={15} /></button></div>}
                {user.role === 'AGENT' && <><div className="dash-stat-grid"><div className="dash-stat"><span>MY LISTINGS</span><strong>{listings.length}</strong><small>All listing statuses</small></div><div className="dash-stat"><span>PUBLISHED</span><strong>{listings.filter(x => x.status === 'PUBLISHED').length}</strong><small>Visible on marketplace</small></div><div className="dash-stat"><span>ENQUIRIES</span><strong>{enquiries.length}</strong><small>Customer messages received</small></div></div>
                    <section className="dash-panel verification-panel"><div className="dash-panel-title"><div><span className="section-kicker">AGENT CREDENTIALS</span><h2>Verification status</h2></div><span className={`status-pill ${approved ? 'approved' : user.agentProfile?.verificationStatus === 'REJECTED' ? 'rejected' : 'pending'}`}>{pretty(displayedVerificationStatus)}</span></div><p>{approved ? 'Your Level 2 identity verification is approved. You can submit properties for marketplace review.' : displayedVerificationStatus === 'PENDING' ? 'Your verification submission is awaiting manual review. Approval is never automatic.' : user.agentProfile?.verificationStatus === 'REJECTED' ? 'Your verification needs attention. Open the verification centre to review the feedback and resubmit the required information.' : 'Complete the three-stage agent verification process. Level 2 approval is required before you can submit property listings.'}</p><div className="application-meta"><span><b>LEVEL 1</b>{pretty(user.agentProfile?.level1Status || 'NOT_SUBMITTED')}</span><span><b>LEVEL 2</b>{pretty(user.agentProfile?.level2Status || 'NOT_SUBMITTED')}</span><span><b>LEVEL 3</b>{pretty(user.agentProfile?.level3Status || 'NOT_SUBMITTED')}</span></div>{user.agentProfile?.reviewNote && <p className="review-note">Review note: {user.agentProfile.reviewNote}</p>}<button className="gold-btn" onClick={onVerify}> {approved ? 'Manage verification' : displayedVerificationStatus === 'PENDING' ? 'View application' : 'Continue verification'} <ShieldCheck size={16} /></button></section>
                    <section className="dash-panel"><div className="dash-panel-title"><div><span className="section-kicker">PROPERTY MANAGEMENT</span><h2>Your listings</h2></div><span className="dash-count">{listings.length} total</span></div>{loading ? <div className="dash-empty">Loading your listingsâ€¦</div> : listings.length === 0 ? <div className="dash-empty dash-empty-action"><div><Building2 size={24} /><b>No properties listed yet</b><span>Your agent account is approved. Add your first property to start receiving enquiries.</span></div><button className="gold-btn" onClick={onAddListing}><Plus size={16} /> Add your first property</button></div> : <div className="dash-table-wrap"><table className="dash-table"><thead><tr><th>PROPERTY</th><th>LOCATION</th><th>PRICE</th><th>STATUS</th><th>UPDATE</th></tr></thead><tbody>{listings.map(p => <tr key={p.id}><td><b>{p.title}</b><small>{pretty(p.transactionType)}</small></td><td>{p.city}, {p.state}</td><td>{money(p.priceNaira)}</td><td><span className={`status-pill ${p.status === 'PUBLISHED' ? 'approved' : 'pending'}`}>{pretty(p.status)}</span></td><td>{['PUBLISHED', 'PAUSED'].includes(p.status) ? <select aria-label={`Update ${p.title} status`} disabled={busy === p.id} value={p.status} onChange={e => void changeStatus(p.id, e.target.value)}><option value={p.status}>{pretty(p.status)}</option>{(p.status === 'PUBLISHED' ? ['PAUSED', 'SOLD', 'RENTED'] : ['PUBLISHED']).map(x => <option key={x} value={x}>{pretty(x)}</option>)}</select> : ['SOLD', 'RENTED'].includes(p.status) ? <button className="approve-btn" disabled={busy === p.id} onClick={() => void changeStatus(p.id, 'PENDING_REVIEW')}>Request relisting</button> : <span className={`status-pill ${p.status === 'PUBLISHED' ? 'approved' : p.status === 'REJECTED' ? 'rejected' : 'pending'}`}>{pretty(p.status)}</span>}</td></tr>)}</tbody></table></div>}</section>
                    <section className="dash-panel"><div className="dash-panel-title"><div><span className="section-kicker">BUYER COMMUNICATION</span><h2>In-app conversations</h2></div><span className="dash-count">{chatList.length} chats</span></div>{chatList.length === 0 ? <div className="dash-empty">Buyer conversations about your properties will appear here.</div> : <div className="admin-record-list">{chatList.map(c => <article className="admin-record" key={c.id}><div><b>{c.buyer?.name || 'Buyer'} Â· {c.property?.title}</b><small>{c.property?.city}, {c.property?.state}</small><small>{c.messages?.[0]?.body || 'No messages yet'}</small></div><button className="gold-btn" onClick={() => setActiveChat(c.id)}>Open conversation</button></article>)}</div>}</section><section className="dash-panel"><div className="dash-panel-title"><div><span className="section-kicker">GROW YOUR PRESENCE</span><h2>Agent plans</h2></div><span className="dash-count">{activePlan ? `${pretty(activePlan)} active` : 'Choose a plan'}</span></div><p>Subscriptions support listing visibility and promotional tools. Payments are for platform services only; the platform does not collect property deposits or rent.</p><div className="dash-stat-grid">{plans.map(plan => <div className="dash-stat" key={plan.id}><span>{plan.name.toUpperCase()}</span><strong>{money(String(plan.amountNaira))}</strong><small>{plan.listingLimit} listings Â· {plan.featuredSlots} featured Â· 30 days</small><button className="gold-btn" disabled={busy === plan.id || activePlan === plan.id} onClick={() => void subscribe(plan.id)}>{busy === plan.id ? 'Opening checkoutâ€¦' : activePlan === plan.id ? 'Current plan' : 'Choose plan'}</button></div>)}</div><small className="private-doc-note">Secure checkout is handled by Paystack. Live payment requires PAYSTACK_SECRET_KEY in the server environment.</small></section><section className="dash-panel"><div className="dash-panel-title"><div><span className="section-kicker">CUSTOMER CONTACT</span><h2>Recent enquiries</h2></div><span className="dash-count">{enquiries.length} received</span></div>{loading ? <div className="dash-empty">Loading enquiriesâ€¦</div> : enquiries.length === 0 ? <div className="dash-empty">No enquiries yet. When customers contact you about a property, their messages will appear here.</div> : <div className="dash-enquiry-list">{enquiries.map(e => <article className="dash-enquiry" key={e.id}><div><b>{e.customer.name}</b><small>{e.customer.email}{e.customer.phone ? ` Â· ${e.customer.phone}` : ''}</small><span>Regarding: {e.property.title}</span><p>{e.message}</p></div><time>{new Date(e.createdAt).toLocaleDateString('en-NG')}</time></article>)}</div>}</section><section className="dash-panel"><div className="dash-panel-title"><div><span className="section-kicker">YOUR SHORTLIST</span><h2>Saved properties</h2></div><span className="dash-count">{saved.length} saved</span></div>{saved.length === 0 ? <div className="dash-empty">Properties you save while browsing will appear here.</div> : <div className="saved-property-list">{saved.map(p => <article className="saved-property" key={p.id}>{p.coverImageUrl && <img src={p.coverImageUrl} alt={p.title} />}<div><b>{p.title}</b><span>{p.area ? `${p.area}, ` : ''}{p.city}, {p.state}</span><strong>{money(p.priceNaira)}</strong></div></article>)}</div>}</section></>}
                {user.role === 'ADMIN' && <><div className="dash-stat-grid"><div className="dash-stat"><span>AWAITING REVIEW</span><strong>{applications.length}</strong><small>Pending applications</small></div><div className="dash-stat"><span>REVIEW TARGET</span><strong>24h</strong><small>For complete applications</small></div><div className="dash-stat"><span>WORKFLOW</span><strong>Manual</strong><small>No automatic approvals</small></div></div><section className="dash-panel"><div className="dash-panel-title"><div><span className="section-kicker">PLATFORM OVERVIEW</span><h2>Marketplace analytics</h2></div></div><div className="dash-stat-grid">{[['USERS', metrics?.users], ['AGENTS', metrics?.agents], ['PENDING AGENTS', metrics?.pendingAgents], ['PUBLISHED LISTINGS', metrics?.publishedListings], ['PENDING LISTINGS', metrics?.pendingListings], ['ENQUIRIES', metrics?.enquiries], ['SAVED PROPERTIES', metrics?.favorites]].map(([label, value]) => <div className="dash-stat" key={String(label)}><span>{label}</span><strong>{value ?? 'â€”'}</strong><small>Live database count</small></div>)}</div></section><section className="dash-panel"><div className="dash-panel-title"><div><span className="section-kicker">TRUST & SAFETY</span><h2>Agent verification queue</h2></div><span className="dash-count">{applications.length} awaiting</span></div>{loading ? <div className="dash-empty">Loading applicationsâ€¦</div> : applications.length === 0 ? <div className="dash-empty"><Check size={22} /> All caught up. There are no pending applications.</div> : <div className="application-list">{applications.map(a => <article className="application-card" key={a.id}><div className="application-head"><div><h3>{a.applicant.name}</h3><p>{a.applicant.email}{a.applicant.phone ? ` Â· ${a.applicant.phone}` : ''}</p></div><span className="status-pill pending"><Clock3 size={12} /> {pretty(a.status)}</span></div><div className="application-meta"><span><b>Agency</b>{a.agencyName || 'Not provided'}</span><span><b>Registration no.</b>{a.registrationNumber || 'Not provided'}</span><span><b>Submitted</b>{new Date(a.submittedAt).toLocaleString('en-NG')}</span><span><b>Document</b>{a.documentAvailable ? <a className="private-doc-link" href={`${API}/admin/verifications/${a.id}/document`} target="_blank" rel="noreferrer">View securely</a> : 'Not available'}</span></div><label className="review-input">Internal review note<textarea value={note[a.id] || ''} onChange={e => setNote({ ...note, [a.id]: e.target.value })} placeholder="Record the reason for your decision (at least 5 characters)â€¦" maxLength={500} /></label><div className="application-actions"><button disabled={busy === a.id} className="approve-btn" onClick={() => void review(a.id, 'APPROVED')}><Check size={15} /> Approve agent</button><button disabled={busy === a.id} className="reject-btn" onClick={() => void review(a.id, 'REJECTED')}><X size={15} /> Reject application</button></div><small className="private-doc-note"><Eye size={13} /> Certificate files are stored privately and are not exposed in this queue.</small></article>)}</div>}</section><section className="dash-panel"><div className="dash-panel-title"><div><span className="section-kicker">LISTING QUALITY</span><h2>Property moderation queue</h2></div><span className="dash-count">{reviewListings.length} awaiting</span></div>{loading ? <div className="dash-empty">Loading property submissionsâ€¦</div> : reviewListings.length === 0 ? <div className="dash-empty">No properties are waiting for review.</div> : <div className="application-list">{reviewListings.map(p => <article className="application-card" key={p.id}><div className="application-head"><div><h3>{p.title}</h3><p>{p.owner.name} Â· {p.owner.email}</p></div><span className="status-pill pending">Pending review</span></div>{p.coverImageUrl && <img src={p.coverImageUrl} alt={p.title} style={{ width: '100%', maxHeight: 220, objectFit: 'cover', borderRadius: 8, marginTop: 14 }} />}<div className="application-meta"><span><b>Price</b>{money(p.priceNaira)}</span><span><b>Location</b>{p.area ? `${p.area}, ` : ''}{p.city}, {p.state}</span><span><b>Type</b>{pretty(p.propertyType)} Â· {pretty(p.transactionType)}</span><span><b>Photos</b>{p.images?.length || 0} uploaded</span></div><p>{p.description}</p><label className="review-input">Review note<textarea value={note[p.id] || ''} onChange={e => setNote({ ...note, [p.id]: e.target.value })} placeholder="Reason for decision (at least 5 characters)â€¦" maxLength={500} /></label><div className="application-actions"><button disabled={busy === p.id} className="approve-btn" onClick={() => void reviewListing(p.id, 'APPROVED')}><Check size={15} /> Approve listing</button><button disabled={busy === p.id} className="reject-btn" onClick={() => void reviewListing(p.id, 'REJECTED')}><X size={15} /> Reject listing</button></div></article>)}</div>}</section></>}
                {user.role === 'CUSTOMER' && <><section className="dash-panel"><span className="section-kicker">ACCOUNT</span><h2>Your Sham Haven account</h2><p>You're signed in as a property seeker. Save homes you're interested in and contact advertisers directly from each property page.</p><button className="gold-btn" onClick={onBack}>Explore properties <Plus size={16} /></button></section><section className="dash-panel"><div className="dash-panel-title"><div><span className="section-kicker">BUYER COMMUNICATION</span><h2>Your conversations</h2></div><span className="dash-count">{chatList.length} chats</span></div>{chatList.length === 0 ? <div className="dash-empty">Your messages with property advertisers will appear here.</div> : <div className="admin-record-list">{chatList.map(c => <article className="admin-record" key={c.id}><div><b>{c.seller?.name || 'Advertiser'} Â· {c.property?.title}</b><small>{c.property?.city}, {c.property?.state}</small><small>{c.messages?.[0]?.body || 'No messages yet'}</small></div><button className="gold-btn" onClick={() => setActiveChat(c.id)}>Open conversation</button></article>)}</div>}</section><section className="dash-panel"><div className="dash-panel-title"><div><span className="section-kicker">YOUR SHORTLIST</span><h2>Saved properties</h2></div><span className="dash-count">{saved.length} saved</span></div>{loading ? <div className="dash-empty">Loading saved propertiesâ€¦</div> : saved.length === 0 ? <div className="dash-empty">You haven't saved any properties yet. Browse the marketplace and tap the heart on a property you like.</div> : <div className="saved-property-list">{saved.map(p => <article className="saved-property" key={p.id}>{p.coverImageUrl && <img src={p.coverImageUrl} alt={p.title} />}<div><b>{p.title}</b><span>{p.area ? `${p.area}, ` : ''}{p.city}, {p.state}</span><strong>{money(p.priceNaira)}</strong></div></article>)}</div>}</section></>}
            </main></div><AnimatePresence>{notice && <motion.div className="dash-live" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }}>{notice}</motion.div>}</AnimatePresence>{activeChat && <ChatWindow conversationId={activeChat} onClose={() => setActiveChat(null)} />}</div>
}


type AdminAgent = { id: string; name: string; email: string; phone?: string | null; accountStatus: string; suspensionReason?: string | null; propertyCount: number; agentProfile?: { id: string; agencyName?: string | null; registrationNumber?: string | null; verificationStatus: string; reviewNote?: string | null; level1Status?: string; level2Status?: string; level3Status?: string; trustedAt?: string | null } | null };
type AdminProperty = { id: string; title: string; city: string; state: string; priceNaira: string; status: string; deletedAt?: string | null; owner: { id: string; name: string; email: string } };
type AdminReport = { id: string; targetType: string; targetId: string; reason: string; details?: string | null; status: string; createdAt: string; reporter: { name: string; email: string }; conversation?: { id: string; property: { title: string }; buyer: { name: string }; seller: { name: string } } | null };
type AuditEntry = { id: string; actorId?: string | null; action: string; targetType: string; targetId: string; metadata?: unknown; createdAt: string };
function AdminConsole({ user, onBack, onLogout }: { user: User; onBack: () => void; onLogout: () => void }) {
    const [tab, setTab] = useState<'overview' | 'agents' | 'properties' | 'reports' | 'applications' | 'audit' | 'admins' | 'saved'>('overview');
    const [adminUsers, setAdminUsers] = useState<any[]>([]), [saved, setSaved] = useState<SavedProperty[]>([]), [metrics, setMetrics] = useState<Metrics | null>(null), [agents, setAgents] = useState<AdminAgent[]>([]), [properties, setProperties] = useState<AdminProperty[]>([]), [reports, setReports] = useState<AdminReport[]>([]), [levelApplications, setLevelApplications] = useState<any[]>([]), [audit, setAudit] = useState<AuditEntry[]>([]), [conversation, setConversation] = useState<any>(null), [q, setQ] = useState(''), [status, setStatus] = useState(''), [busy, setBusy] = useState(''), [notice, setNotice] = useState('');
    const load = useCallback(async () => {
        const results = await Promise.allSettled([
            api('/admin/analytics'),
            api('/admin/agents'),
            api('/admin/properties'),
            api('/admin/reports'),
            user.adminLevel === 'SUPPORT_ADMIN' ? Promise.resolve([]) : api('/admin/audit-logs'),
            user.adminLevel === 'SUPPORT_ADMIN' ? Promise.resolve([]) : api('/admin/agent-verification')
        ]);

        const [m, a, p, r, l, lv] = results;
        const errors: string[] = [];

        if (m.status === 'fulfilled') setMetrics(m.value);
        else errors.push('Analytics: ' + String(m.reason?.message || m.reason));

        if (a.status === 'fulfilled') setAgents(a.value);
        else errors.push('Agents failed to load');

        if (p.status === 'fulfilled') setProperties(p.value);
        else errors.push('Properties failed to load');

        if (r.status === 'fulfilled') setReports(r.value);
        else errors.push('Reports failed to load');

        if (l.status === 'fulfilled') setAudit(l.value);
        else errors.push('Audit history failed to load');

        if (lv.status === 'fulfilled') setLevelApplications(lv.value);
        else errors.push('Three-level agent verification queue failed to load');

        setNotice(errors.join('. '));
    }, [user.adminLevel]);
    useEffect(() => { void load() }, [load]);
    useEffect(() => { api('/customer/favorites').then(setSaved).catch(() => setSaved([])) }, []);
    useEffect(() => { if (tab === 'admins' && user.adminLevel === 'SUPER_ADMIN') api('/admin/admins').then(setAdminUsers).catch(e => setNotice((e as Error).message)) }, [tab, user.adminLevel]);
    async function action(key: string, path: string, method: string, body?: unknown) { setBusy(key); try { await api(path, { method, body: body === undefined ? undefined : JSON.stringify(body) }); setNotice('Action completed successfully.'); await load() } catch (e) { setNotice((e as Error).message) } finally { setBusy('') } }
    async function reviewVerificationLevel(profileId: string, level: 'LEVEL_1' | 'LEVEL_2' | 'LEVEL_3', decision: 'APPROVED' | 'REJECTED' | 'NEEDS_CHANGES' | 'REVOKED') { const note = window.prompt(`Review note for ${level.replace('_', ' ')} (${decision.toLowerCase()}):`); if (!note || note.trim().length < 5) return; await action(profileId, `/admin/agent-verification/${profileId}/review`, 'POST', { level, decision, note }) }
    async function reviewProperty(id: string, decision: 'APPROVED' | 'REJECTED') { const note = window.prompt('Enter the property review reason (minimum 5 characters):', decision === 'APPROVED' ? 'Listing details reviewed and approved.' : 'Listing does not meet marketplace requirements.'); if (!note) return; await action(id, `/admin/listings/${id}/review`, 'POST', { decision, note }) }
    async function openConversation(r: AdminReport) { const reason = window.prompt('Why do you need to access this reported conversation? (This reason is recorded in the audit log.)'); if (!reason || reason.trim().length < 10) return; try { const data = await api(`/admin/reports/${r.id}/conversation/access`, { method: 'POST', body: JSON.stringify({ reason }) }); setConversation(data) } catch (e) { setNotice((e as Error).message) } }
    const visibleAgents = agents.filter(a => !q || `${a.name} ${a.email} ${a.phone || ''} ${a.agentProfile?.agencyName || ''}`.toLowerCase().includes(q.toLowerCase()));
    const visibleProperties = properties.filter(p => (!q || `${p.title} ${p.city} ${p.state} ${p.owner.name}`.toLowerCase().includes(q.toLowerCase())) && (!status || p.status === status));
    return <div className="dashboard-shell"><header className="dashboard-top"><button className="dash-back" onClick={onBack}><ArrowLeft size={17} /> Back to marketplace</button><a className="brand" href="#admin"><span className="brand-mark">âŒ‚</span><span>Sham<span className="gold">Haven</span><small>ADMIN CONTROL CENTRE</small></span></a><div className="dash-user"><span>{user.name}</span><button className="icon-btn" title="Sign out" onClick={onLogout}><LogOut size={17} /></button></div></header>
        <div className="dashboard-layout"><aside className="dash-sidebar"><span className="section-kicker">ADMINISTRATION</span>{([...([['overview', 'Overview'], ['agents', 'Agents & accounts'], ['properties', 'All properties'], ['reports', 'Reports & safety']] as const), ...(user.adminLevel !== 'SUPPORT_ADMIN' ? [['applications', 'Verifications'] as const] : []), ...(user.adminLevel !== 'SUPPORT_ADMIN' ? [['audit', 'Audit history'] as const] : []), ...(user.adminLevel === 'SUPER_ADMIN' ? [['admins', 'Administrator access'] as const] : []), ['saved', 'Saved properties'] as const]).map(([key, label]) => <button key={key} className={tab === key ? 'dash-side-active' : 'dash-side-muted'} onClick={() => { setTab(key); setQ(''); setStatus('') }}>{label}</button>)}<div className="dash-side-foot"><ShieldCheck size={17} /><span>Trust & safety<br /><small>Privileged actions are recorded</small></span></div></aside>
            <main className="dash-main"><div className="dash-heading"><div><span className="section-kicker">SHAM HAVEN / ADMIN</span><h1>{({ overview: 'Control centre', agents: 'Agent directory', properties: 'Property management', reports: 'Reports & investigations', applications: 'Verification queue', audit: 'Audit history', admins: 'Administrator access', saved: 'Saved properties' } as const)[tab]}</h1><p>Manage marketplace activity, protect users and review important changes.</p></div><div className="dash-heading-actions"><button className="dash-refresh" onClick={() => void load()}><RefreshCw size={15} /> Refresh data</button></div></div>
                {notice && <div className="dash-notice" role="status">{notice}<button onClick={() => setNotice('')}><X size={15} /></button></div>}
                {tab === 'overview' && <><div className="dash-stat-grid">{[['TOTAL USERS', metrics?.users], ['AGENTS', metrics?.agents], ['PENDING AGENTS', metrics?.pendingAgents], ['PUBLISHED PROPERTIES', metrics?.publishedListings], ['PENDING PROPERTIES', metrics?.pendingListings], ['ENQUIRIES', metrics?.enquiries]].map(([label, value]) => <div className="dash-stat" key={String(label)}><span>{label}</span><strong>{value ?? 'â€”'}</strong></div>)}</div><div className="dash-panel"><div className="dash-panel-title"><div><span className="section-kicker">ADMIN POWERS</span><h2>Full marketplace oversight</h2></div></div><p>Manage agent records, revoke marketplace verification, suspend accounts, remove or restore listings, review user reports, access reported message records with an audit reason, and inspect administrator activity.</p><div className="admin-shortcuts">{([['agents', 'Manage agents'], ['properties', 'Manage properties'], ['reports', 'Review reports'], ['applications', 'Review applications'], ['audit', 'View audit history']] as const).map(([key, label]) => <button className="gold-btn" key={key} onClick={() => setTab(key)}>{label}</button>)}</div></div><div className="dash-panel"><h2>Important privacy rule</h2><p>Private conversations are visible only to the participants by default. Administrators can open a conversation only when it has been reported, and the access reason is recorded.</p></div></>}
                {tab === 'agents' && <section className="dash-panel"><div className="dash-panel-title"><div><span className="section-kicker">AGENT RECORDS</span><h2>All registered agents</h2></div><span className="dash-count">{visibleAgents.length} agents</span></div><input className="admin-search" placeholder="Search name, email, phone or agency" value={q} onChange={e => setQ(e.target.value)} /><div className="admin-record-list">{visibleAgents.map(a => <article className="admin-record" key={a.id}><div><b>{a.name}</b><small>{a.email} Â· {a.phone || 'No phone provided'}</small><small>{a.agentProfile?.agencyName || 'Independent advertiser'} Â· {a.agentProfile?.registrationNumber || 'No registration number'}</small><small>{a.propertyCount} properties Â· Level 2 {pretty(a.agentProfile?.level2Status || 'NOT_SUBMITTED')} Â· Level 3 {pretty(a.agentProfile?.level3Status || 'NOT_SUBMITTED')} Â· Account {pretty(a.accountStatus)}</small>{a.suspensionReason && <small>Suspension reason: {a.suspensionReason}</small>}{a.agentProfile?.reviewNote && <small>Latest review: {a.agentProfile.reviewNote}</small>}</div><div className="admin-actions">{user.adminLevel !== 'SUPPORT_ADMIN' && a.agentProfile?.verificationStatus === 'APPROVED' && <button className="reject-btn" disabled={!!busy} onClick={() => { const reason = window.prompt('Reason for revoking marketplace verification:'); if (reason) void action(a.id, `/admin/agents/${a.id}/revoke`, 'POST', { reason }) }}>Revoke verification</button>}{user.adminLevel !== 'SUPPORT_ADMIN' && a.agentProfile?.level2Status === 'REVOKED' && a.agentProfile?.level1Status === 'APPROVED' && <button className="approve-btn" disabled={!!busy} onClick={() => { const reason = window.prompt('Reason for restoring marketplace verification:'); if (reason) void action(a.id, `/admin/agents/${a.id}/restore-verification`, 'POST', { reason }) }}>Restore verification</button>}{user.adminLevel !== 'SUPPORT_ADMIN' && a.agentProfile?.level3Status === 'APPROVED' && <button className="reject-btn" disabled={!!busy} onClick={() => { const reason = window.prompt('Reason for revoking Trusted Agent status:'); if (reason) void action(a.id, `/admin/agent-verification/${a.agentProfile!.id}/review`, 'POST', { level: 'LEVEL_3', decision: 'REVOKED', note: reason }) }}>Revoke Trusted badge</button>}{user.adminLevel !== 'SUPPORT_ADMIN' && a.accountStatus === 'ACTIVE' ? <button className="reject-btn" disabled={!!busy} onClick={() => { const reason = window.prompt('Reason for suspending this account:'); if (reason) void action(a.id, `/admin/agents/${a.id}/suspend`, 'POST', { reason }) }}>Suspend account</button> : user.adminLevel !== 'SUPPORT_ADMIN' ? <button className="approve-btn" disabled={!!busy} onClick={() => void action(a.id, `/admin/agents/${a.id}/activate`, 'POST')}>Reactivate account</button> : null}</div></article>)}{!visibleAgents.length && <div className="dash-empty">No agents match this search.</div>}</div></section>}
                {tab === 'properties' && <section className="dash-panel"><div className="dash-panel-title"><div><span className="section-kicker">LISTING INVENTORY</span><h2>Every property on the platform</h2></div><span className="dash-count">{visibleProperties.length} records</span></div><input className="admin-search" placeholder="Search title, location or advertiser" value={q} onChange={e => setQ(e.target.value)} /><select className="admin-search" value={status} onChange={e => setStatus(e.target.value)}><option value="">All statuses</option>{['DRAFT', 'PENDING_REVIEW', 'PUBLISHED', 'PAUSED', 'REJECTED', 'SOLD', 'RENTED', 'EXPIRED'].map(x => <option key={x} value={x}>{pretty(x)}</option>)}</select><div className="admin-record-list">{visibleProperties.map(p => <article className="admin-record" key={p.id}><div><b>{p.title}</b><small>{p.city}, {p.state} Â· {money(p.priceNaira)}</small><small>Advertiser: {p.owner.name} ({p.owner.email})</small><small>{pretty(p.status)} {p.deletedAt ? 'Â· Removed from public view' : ''} Â· ID {p.id}</small></div><div className="admin-actions">{user.adminLevel !== 'SUPPORT_ADMIN' && p.status === 'PENDING_REVIEW' && !p.deletedAt && <><button className="approve-btn" disabled={!!busy} onClick={() => void reviewProperty(p.id, 'APPROVED')}>Approve listing</button><button className="reject-btn" disabled={!!busy} onClick={() => void reviewProperty(p.id, 'REJECTED')}>Reject listing</button></>}{user.adminLevel === 'SUPPORT_ADMIN' ? null : p.deletedAt ? <button className="approve-btn" disabled={!!busy} onClick={() => void action(p.id, `/admin/properties/${p.id}/restore`, 'POST', { status: 'PENDING_REVIEW' })}>Restore for review</button> : <button className="reject-btn" disabled={!!busy} onClick={() => { const reason = window.prompt('Reason for removing this property from public view:'); if (reason) void action(p.id, `/admin/properties/${p.id}`, 'DELETE', { reason }) }}>Remove property</button>}</div></article>)}</div></section>}
                {tab === 'reports' && <section className="dash-panel"><div className="dash-panel-title"><div><span className="section-kicker">USER SAFETY</span><h2>Reports and complaints</h2></div><span className="dash-count">{reports.length} reports</span></div><div className="admin-record-list">{reports.map(r => <article className="admin-record" key={r.id}><div><b>{pretty(r.targetType)} Â· {r.reason}</b><small>Reported by {r.reporter.name} ({r.reporter.email}) Â· {new Date(r.createdAt).toLocaleString()}</small><small>{r.details || 'No additional details'} Â· Status: {pretty(r.status)}</small>{r.conversation && <small>Conversation about: {r.conversation.property.title} Â· {r.conversation.buyer.name} â†” {r.conversation.seller.name}</small>}</div><div className="admin-actions">{r.conversation && <button className="gold-btn" onClick={() => void openConversation(r)}>Open reported chat</button>}<button className="approve-btn" onClick={() => { const note = window.prompt('Resolution note:'); if (note) void action(r.id, `/admin/reports/${r.id}`, 'PATCH', { status: 'RESOLVED', note }) }}>Resolve</button><button className="reject-btn" onClick={() => { const note = window.prompt('Reason for dismissing report:'); if (note) void action(r.id, `/admin/reports/${r.id}`, 'PATCH', { status: 'DISMISSED', note }) }}>Dismiss</button></div></article>)}{!reports.length && <div className="dash-empty">No reports have been submitted.</div>}</div></section>}

{tab === 'applications' && user.adminLevel !== 'SUPPORT_ADMIN' && (
  <section className="dash-panel">
    <div className="dash-panel-title">
      <div>
        <span className="section-kicker">THREE-LEVEL IDENTITY REVIEW</span>
        <h2>Agent verification submissions</h2>
      </div>
      <span className="dash-count">
        {levelApplications.length} agents
      </span>
    </div>

    {levelApplications.map((app: any) => {
      const profile = app.profile || {};
      const applicant = app.applicant || {};
      const levels = app.levels || {};
      const evidenceItems = Array.isArray(app.evidence) ? app.evidence : [];
      const documents = Array.isArray(app.documents) ? app.documents : [];
      const reviews = Array.isArray(app.reviews) ? app.reviews : [];

      return (
        <article className="application-card" key={app.id}>
          <div className="application-head">
            <div>
              <h3>
                {profile.legalName || applicant.name || 'Unnamed applicant'}
              </h3>

              <p>
                {applicant.email || 'No email'} Â·
                {' '}{applicant.phone || 'No phone'} Â·
                {' '}{profile.operatingCity || 'City pending'},
                {' '}{profile.operatingState || 'State pending'}
              </p>

              {profile.profilePhotoUrl && (
                <img
                  src={profile.profilePhotoUrl}
                  alt="Agent profile"
                  loading="lazy"
                  style={{
                    width: 76,
                    height: 76,
                    objectFit: 'cover',
                    borderRadius: 10
                  }}
                />
              )}

              <p>
                Bank name: {profile.bankAccountHolderName || 'â€”'} Â·
                Company: {profile.isRegisteredCompany ? 'Yes' : 'No'}
              </p>

              <p>
                Contact details are shown above for follow-up; OTP checks
                are not required.
              </p>

              <p>
                Guarantor: {profile.guarantorName || 'â€”'} (
                {profile.guarantorPhone || 'â€”'})
              </p>

              <p>
                Manually compare the NIN document photograph with the
                guided face video below. No automated face match is performed.
              </p>
            </div>
          </div>

          <div className="application-meta">
            {(['LEVEL_1', 'LEVEL_2', 'LEVEL_3'] as const).map(level => {
              const key = level.toLowerCase().replace('_', '') as
                'level1' | 'level2' | 'level3';

              return (
                <span key={level}>
                  <b>{level.replace('_', ' ')}</b>
                  {pretty(String(levels[key] || 'NOT_SUBMITTED'))}
                </span>
              );
            })}
          </div>

          <div className="application-meta">
            {evidenceItems.length ? (
              evidenceItems.map((evidence: any, index: number) => (
                <span key={evidence.id || index}>
                  <b>{pretty(String(evidence.type || 'EVIDENCE'))}</b>
                  {evidence.title || 'Untitled evidence'}
                  {' Â· '}
                  {evidence.propertyLocation || evidence.contactName || ''}
                  {evidence.contactPhone ? ` Â· ${evidence.contactPhone}` : ''}
                  {evidence.relationship ? ` Â· ${evidence.relationship}` : ''}
                  {evidence.transactionDate
                    ? ` Â· ${new Date(evidence.transactionDate).toLocaleDateString()}`
                    : ''}
                  <small>{evidence.details || ''}</small>
                </span>
              ))
            ) : (
              <span>
                <b>Evidence</b>
                No evidence submitted.
              </span>
            )}
          </div>

          <div className="application-meta">
            {documents.length ? (
              documents.map((doc: any, index: number) => (
                <span key={doc.id || index}>
                  <b>{pretty(String(doc.type || 'DOCUMENT'))}</b>

                  <a
                    className="private-doc-link"
                    href={`${API}/admin/agent-verification/documents/${doc.id}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open securely
                  </a>

                  <small>
                    {pretty(String(doc.status || 'UNKNOWN'))} Â·
                    {' '}{doc.originalName || 'Document'} Â·
                    {' '}{Math.ceil(Number(doc.sizeBytes || 0) / 1024)} KB
                  </small>

                  {doc.reviewNote && (
                    <small>{doc.reviewNote}</small>
                  )}
                </span>
              ))
            ) : (
              <span>
                <b>Documents</b>
                No documents uploaded.
              </span>
            )}
          </div>

          <div className="admin-actions">
            {(['LEVEL_1', 'LEVEL_2', 'LEVEL_3'] as const)
              .filter(level => {
                const key = level.toLowerCase().replace('_', '') as
                  'level1' | 'level2' | 'level3';

                return ['PENDING', 'UNDER_REVIEW'].includes(
                  String(levels[key] || '')
                );
              })
              .map(level => (
                <div key={level} className="application-actions">
                  <b>{level.replace('_', ' ')} review</b>

                  <button
                    className="approve-btn"
                    disabled={!!busy}
                    onClick={() =>
                      void reviewVerificationLevel(
                        app.id,
                        level,
                        'APPROVED'
                      )
                    }
                  >
                    Approve
                  </button>

                  <button
                    className="reject-btn"
                    disabled={!!busy}
                    onClick={() =>
                      void reviewVerificationLevel(
                        app.id,
                        level,
                        'NEEDS_CHANGES'
                      )
                    }
                  >
                    Request changes
                  </button>

                  <button
                    className="reject-btn"
                    disabled={!!busy}
                    onClick={() =>
                      void reviewVerificationLevel(
                        app.id,
                        level,
                        'REJECTED'
                      )
                    }
                  >
                    Reject
                  </button>
                </div>
              ))}
          </div>

          <div className="application-meta">
            {reviews.map((review: any, index: number) => (
              <span key={review.id || index}>
                <b>
                  {pretty(String(review.level || 'LEVEL'))} Â·
                  {' '}{pretty(String(review.decision || 'UNKNOWN'))}
                </b>

                {review.reviewer?.name || 'Administrator'}
                {' Â· '}
                {review.createdAt
                  ? new Date(review.createdAt).toLocaleString()
                  : 'Date unavailable'}

                <small>{review.note || 'No review note.'}</small>
              </span>
            ))}
          </div>

          <small className="private-doc-note">
            Private identity documents. Opening a document is recorded
            in the audit history.
          </small>
        </article>
      );
    })}

    {!levelApplications.length && (
      <div className="dash-empty">
        No three-level verification submissions are awaiting review.
      </div>
    )}
  </section>
)}

  {tab === 'audit' && <section className="dash-panel"><div className="dash-panel-title"><div><span className="section-kicker">ACCOUNTABILITY</span><h2>Administrator and platform activity</h2></div><span className="dash-count">Latest {audit.length}</span></div><div className="admin-record-list">{audit.map(a => <article className="admin-record" key={a.id}><div><b>{pretty(a.action)}</b><small>{a.targetType} Â· {a.targetId}</small><small>Actor: {a.actorId || 'System'} Â· {new Date(a.createdAt).toLocaleString()}</small><small>{a.metadata ? JSON.stringify(a.metadata) : ''}</small></div></article>)}{!audit.length && <div className="dash-empty">No audit events found.</div>}</div></section>}
                {tab === 'saved' && <section className="dash-panel"><div className="dash-panel-title"><div><span className="section-kicker">YOUR SHORTLIST</span><h2>Saved properties</h2></div><span className="dash-count">{saved.length} saved</span></div>{saved.length === 0 ? <div className="dash-empty">Properties you save while browsing will appear here.</div> : <div className="saved-property-list">{saved.map(p => <article className="saved-property" key={p.id}>{p.coverImageUrl && <img src={p.coverImageUrl} alt={p.title} />}<div><b>{p.title}</b><span>{p.area ? `${p.area}, ` : ''}{p.city}, {p.state}</span><strong>{money(p.priceNaira)}</strong></div></article>)}</div>}</section>}
                {tab === 'admins' && user.adminLevel === 'SUPER_ADMIN' && <section className="dash-panel"><div className="dash-panel-title"><div><span className="section-kicker">PRIVILEGED ACCESS</span><h2>Administrator accounts</h2></div></div><p>Only the Super Admin can change administrator access levels. Keep this list limited to trusted staff.</p><div className="admin-record-list">{adminUsers.map(a => <article className="admin-record" key={a.id}><div><b>{a.name}</b><small>{a.email} Â· {pretty(a.adminLevel)}</small></div><select className="admin-search" value={a.adminLevel} onChange={async e => { const level = e.target.value; try { await api(`/admin/admins/${a.id}/level`, { method: 'PATCH', body: JSON.stringify({ level }) }); setAdminUsers(old => old.map(x => x.id === a.id ? { ...x, adminLevel: level } : x)); setNotice('Administrator access updated.') } catch (err) { setNotice((err as Error).message) } }}><option value="SUPER_ADMIN">Super Admin</option><option value="ADMIN">Admin</option><option value="SUPPORT_ADMIN">Support Admin</option></select></article>)}</div></section>}
            </main></div>
        {conversation && <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) setConversation(null) }}><div className="admin-chat-modal"><button className="modal-close" onClick={() => setConversation(null)}>Ã—</button><span className="section-kicker">REPORTED CONVERSATION Â· ACCESS LOGGED</span><h2>{conversation.conversation.property.title}</h2><p>{conversation.conversation.buyer.name} â†” {conversation.conversation.seller.name}</p><div className="admin-chat-messages">{conversation.messages.map((m: any) => <div className="admin-chat-message" key={m.id}><b>{m.sender.name}</b><small>{new Date(m.createdAt).toLocaleString()}</small><p>{m.body}</p></div>)}</div></div></div>}
    </div>
}
export default function Dashboard(props: { user: User; onBack: () => void; onLogout: () => void; onVerify: () => void; onAddListing: () => void }) {
    // Admin level is authoritative for routing the admin workspace; this also
    // prevents an elevated admin account from falling into the agent dashboard.
    const isAdmin = props.user.role === 'ADMIN' || Boolean(props.user.adminLevel);
    return isAdmin
        ? <AdminConsole user={props.user} onBack={props.onBack} onLogout={props.onLogout} />
        : <AgentDashboard {...props} />;
}



