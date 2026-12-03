import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { BookOpen, Search, Plus, ArrowLeft, Pencil, Trash2, ThumbsUp, ThumbsDown, Lock, FileText, LifeBuoy, Upload, Download, Newspaper, CheckCircle2 } from 'lucide-react';
import { get, post, patch, del, download } from '../api/client.js';
import { useLoad, useDebounced } from '../lib/hooks.js';
import { useLive } from '../lib/live.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { fmtDate, fmtRelative } from '../lib/format.js';
import { Card, ConfirmButton, ErrorBox, Field, Loading, Modal, ProjectChip, useToast, fieldErrors } from '../components/ui.jsx';

const fmtSize = (b) => (b < 1024 ? `${b} B` : b < 1048576 ? `${Math.round(b / 1024)} KB` : `${(b / 1048576).toFixed(1)} MB`);
const ext = (n) => (n?.split('.').pop() || '').toUpperCase().slice(0, 4);
const ACCEPT = '.pdf,.png,.jpg,.jpeg,.gif,.webp,.txt,.csv,.md,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip';

function ArticleEditor({ article, categories, onClose, onSaved }) {
  const projects = useLoad(() => get('/projects', { status: 'DRAFT,ACTIVE,ON_HOLD,COMPLETED', pageSize: 200, sort: 'name', dir: 'asc' }), []);
  const [f, setF] = useState({ title: article?.title || '', body: article?.body || '', category: article?.category || categories[0] || 'General', visibility: article?.visibility || 'PUBLIC', published: article?.published ?? true, projectId: article?.project?.id || '' });
  const [file, setFile] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const fe = fieldErrors(err);
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      const body = { ...f, projectId: f.projectId || null };
      const r = article ? await patch(`/kb/articles/${article.id}`, body) : await post('/kb/articles', body);
      if (file) { const form = new FormData(); form.append('file', file); await post(`/kb/articles/${r.id}/file`, form); }
      onSaved(r);
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <Modal open size="lg" onClose={onClose} title={article ? 'Edit article' : 'New article'} footer={<><button className="btn btn-light" onClick={onClose}>Cancel</button><button className="btn btn-primary" form="kbf" disabled={busy || f.title.trim().length < 3 || !f.body.trim()}>{busy ? 'Saving…' : f.published ? 'Publish' : 'Save draft'}</button></>}>
      <ErrorBox error={err} />
      <form id="kbf" onSubmit={save}>
        <Field label="Title" error={fe.title}>{(id) => <input id={id} className="form-control" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="How to reset your password" autoFocus />}</Field>
        <div className="row">
          <div className="col-md-4"><Field label="Category" hint="Pick one or type a new one">{(id) => <><input id={id} list="kb-cats" className="form-control" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} /><datalist id="kb-cats">{categories.map((c) => <option key={c} value={c} />)}</datalist></>}</Field></div>
          <div className="col-md-4"><Field label="Project (optional)">{(id) => <select id={id} className="form-select" value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })}><option value="">All projects</option>{(projects.data?.data || []).map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select>}</Field></div>
          <div className="col-md-4"><Field label="Who can read it">{(id) => <select id={id} className="form-select" value={f.visibility} onChange={(e) => setF({ ...f, visibility: e.target.value })}><option value="PUBLIC">Everyone, including clients</option><option value="INTERNAL">Team only</option></select>}</Field></div>
        </div>
        <Field label="Article" hint="Plain text. Use blank lines between paragraphs and • or 1. for lists.">{(id) => <textarea id={id} className="form-control" rows={10} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} style={{ fontFamily: 'inherit', lineHeight: 1.6 }} />}</Field>
        <div className="mb-3"><div className="fw-semibold small mb-1">Document (optional)</div>
          {file || article?.file ? <div className="kb-doc-pick"><FileText size={18} /><span className="flex-grow-1 truncate">{file ? file.name : article.file.name}</span><label className="btn btn-sm btn-light mb-0">Replace<input type="file" className="d-none" accept={ACCEPT} onChange={(e) => setFile(e.target.files?.[0] || null)} /></label></div>
            : <label className="kb-drop"><input type="file" className="d-none" accept={ACCEPT} onChange={(e) => setFile(e.target.files?.[0] || null)} /><Upload size={18} /><span><b>Attach a document</b><small>PDF, Word, Excel, PowerPoint, images or text · up to 20 MB</small></span></label>}</div>
        <div className="form-check form-switch"><input className="form-check-input" type="checkbox" role="switch" id="kbp" checked={f.published} onChange={(e) => setF({ ...f, published: e.target.checked })} /><label className="form-check-label" htmlFor="kbp">Published {f.published ? '' : <span className="text-muted">(draft — only your team can see it)</span>}</label></div>
      </form>
    </Modal>
  );
}

export function KnowledgeBase() {
  const { isCustomer } = useAuth();
  const nav = useNavigate();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') || '');
  const kind = params.get('kind') || '';
  const cat = params.get('category') || '';
  const projectId = params.get('project') || '';
  const authorId = params.get('author') || '';
  const dq = useDebounced(q);
  const set = (k, v) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; });
  const { data, error, loading, reload } = useLoad(() => get('/kb/articles', { q: dq || undefined, category: cat || undefined, kind: kind || undefined, projectId: projectId || undefined, authorId: authorId || undefined }), [dq, cat, kind, projectId, authorId]);
  useLive((e) => e.type === 'kb.changed', () => reload({ silent: true }));
  const creating = params.get('new') === '1';
  const cats = data?.categories || [];
  const filtered = Boolean(dq || cat || projectId || authorId);
  const KINDS = [['', 'Everything', BookOpen], ['documents', 'Documents', FileText], ['articles', 'Articles', Newspaper], ...(isCustomer ? [] : [['resolutions', 'Ticket resolutions', CheckCircle2]])];
  const getFile = (a) => download(`/kb/articles/${a.id}/file`, a.file.name).catch((e) => toast(e.message, 'error'));
  return (
    <>
      <div className="page-header">
        <div><h1 className="h-page">{isCustomer ? 'Help center' : 'Knowledge base'}</h1><div className="sub">{isCustomer ? 'Answers and guides. Can’t find it? Raise a ticket and we’ll help.' : 'Articles, documents and how each ticket was solved — for the team and, when shared, for clients.'}</div></div>
        {!isCustomer ? <button className="btn btn-primary" onClick={() => set('new', '1')}><Plus size={15} /> New article</button> : <Link to="/tickets?new=1" className="btn btn-light"><LifeBuoy size={15} /> Raise a ticket</Link>}
      </div>
      <div className="kb">
        <div className="qd-tabs" role="tablist" aria-label="Type">{KINDS.map(([k, label, Icon]) => <button key={k || 'all'} role="tab" aria-selected={kind === k} className={kind === k ? 'on' : ''} onClick={() => set('kind', k)}><Icon size={15} />{label}{k === '' && data?.totals && <span>{data.totals.all}</span>}{k === 'documents' && data?.totals && <span>{data.totals.documents}</span>}</button>)}</div>
        <div className="qd-filters">
          <div className="search-in"><Search size={15} /><input className="form-control form-control-sm" placeholder="Search titles and text" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search the knowledge base" /></div>
          <select className="form-select form-select-sm" value={cat} onChange={(e) => set('category', e.target.value)} aria-label="Category"><option value="">All categories</option>{cats.map((c) => <option key={c.name} value={c.name}>{c.name} ({c.count})</option>)}</select>
          <select className="form-select form-select-sm" value={projectId} onChange={(e) => set('project', e.target.value)} aria-label="Project"><option value="">All projects</option>{(data?.projects || []).map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name} ({p.count})</option>)}<option value="none">Not tied to a project</option></select>
          {!isCustomer && <select className="form-select form-select-sm" value={authorId} onChange={(e) => set('author', e.target.value)} aria-label="Written by"><option value="">Anyone</option>{(data?.authors || []).map((u) => <option key={u.id} value={u.id}>{u.name} ({u.count})</option>)}</select>}
          {filtered && <button className="btn btn-sm btn-link" onClick={() => { setQ(''); setParams(kind ? { kind } : {}); }}>Clear filters</button>}
          <span className="ms-auto small text-muted">{data ? `${data.data.length} result${data.data.length === 1 ? '' : 's'}` : ''}</span>
        </div>
        <ErrorBox error={error} onRetry={reload} />
        {loading && !data ? <div className="p-3"><Loading rows={6} /></div> : data.data.length === 0 ? (
          <div className="qd-empty"><span className="ic"><BookOpen size={22} /></span><b>{filtered ? 'Nothing matches these filters' : kind === 'documents' ? 'No documents yet' : 'Nothing here yet'}</b>
            <span>{isCustomer ? 'Raise a ticket and we will help you directly.' : kind === 'resolutions' ? 'When a ticket is resolved, its resolution document appears here.' : 'Write an article or attach a document to share what you know.'}</span>
            {!isCustomer && <button className="btn btn-sm btn-primary mt-1" onClick={() => set('new', '1')}><Plus size={14} /> New article</button>}</div>
        ) : (
          <ul className="kb-list">{data.data.map((a) => (
            <li key={a.id}>
              <span className={`kb-ic ${a.file ? 'doc' : a.ticket ? 'res' : ''}`}>{a.file ? <><FileText size={18} /><small>{ext(a.file.name)}</small></> : a.ticket ? <CheckCircle2 size={18} /> : <Newspaper size={18} />}</span>
              <div className="kb-main">
                <Link to={`/kb/${a.id}`} className="kb-title">{a.title}</Link>
                <div className="kb-excerpt">{a.excerpt}</div>
                <div className="kb-tags">
                  <span className="kb-tag">{a.category}</span>
                  {a.project && <span className="kb-tag proj"><ProjectChip code={a.project.code} size={13} />{a.project.code}</span>}
                  {a.ticket && <Link to={`/tickets/${a.ticket.id}`} className="kb-tag tick">Ticket #{a.ticket.number}</Link>}
                  {a.visibility === 'INTERNAL' && <span className="kb-tag lock"><Lock size={10} /> Team only</span>}
                  {!a.published && <span className="kb-tag draft">Draft</span>}
                  <span className="kb-by">{a.authorName ? `${a.authorName} · ` : ''}{fmtRelative(a.updatedAt)}</span>
                </div>
              </div>
              {a.file && <button className="kb-dl" onClick={() => getFile(a)} title={`Download ${a.file.name}`}><Download size={15} /><span><b className="truncate">{a.file.name}</b><small>{fmtSize(a.file.size)}</small></span></button>}
            </li>))}</ul>)}
      </div>
      {creating && <ArticleEditor categories={cats.map((c) => c.name)} onClose={() => set('new', '')} onSaved={(a) => { toast('Article saved', 'success'); nav(`/kb/${a.id}`); }} />}
    </>
  );
}

export function KnowledgeArticle() {
  const { articleId } = useParams();
  const { isCustomer } = useAuth();
  const nav = useNavigate();
  const toast = useToast();
  const { data: a, error, loading, reload } = useLoad(() => get(`/kb/articles/${articleId}`), [articleId]);
  const cats = useLoad(() => get('/kb/articles'), []);
  const [editing, setEditing] = useState(false);
  const [voted, setVoted] = useState(false);
  if (loading && !a) return <Loading rows={8} />;
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  const vote = async (helpful) => { try { await post(`/kb/articles/${a.id}/feedback`, { helpful }); setVoted(true); } catch (e) { toast(e.message, 'error'); } };
  const related = (cats.data?.data || []).filter((x) => x.category === a.category && x.id !== a.id).slice(0, 5);
  return (
    <>
      <div className="mb-2"><Link to="/kb" className="small d-inline-flex align-items-center gap-1 text-muted"><ArrowLeft size={14} /> {isCustomer ? 'Help center' : 'Knowledge base'}</Link></div>
      <div className="row g-3">
        <div className="col-lg-8">
          <Card>
            <div className="d-flex align-items-center gap-2 small text-muted mb-2 flex-wrap"><span className="pill pill-blue">{a.category}</span>{!a.published && <span className="pill pill-warn">Draft</span>}{a.visibility === 'INTERNAL' && <span className="pill pill-neutral"><Lock size={10} /> Team only</span>}<span>Updated {fmtDate(a.updatedAt)}</span>{a.authorName && <span>· by {a.authorName}</span>}
              {a.canEdit && <span className="ms-auto d-flex gap-1"><button className="btn btn-sm btn-light" onClick={() => setEditing(true)}><Pencil size={13} /> Edit</button>
                {a.canDelete && <ConfirmButton className="btn btn-sm btn-ghost btn-icon" title="Delete this article?" message="Clients will no longer see it. This cannot be undone." confirmLabel="Delete" onConfirm={async () => { await del(`/kb/articles/${a.id}`); toast('Article deleted', 'success'); nav('/kb'); }}><Trash2 size={14} aria-label="Delete" /></ConfirmButton>}</span>}
            </div>
            <h1 className="h3 fw-bold mb-2">{a.title}</h1>
            {(a.project || a.ticket) && <div className="d-flex gap-2 flex-wrap mb-3 small">{a.project && <Link to={`/projects/${a.project.id}`} className="kb-tag proj"><ProjectChip code={a.project.code} size={13} />{a.project.name}</Link>}{a.ticket && <Link to={`/tickets/${a.ticket.id}`} className="kb-tag tick">From ticket #{a.ticket.number}</Link>}</div>}
            {a.file && <button className="kb-docbig" onClick={() => download(`/kb/articles/${a.id}/file`, a.file.name).catch((e) => toast(e.message, 'error'))}>
              <span className="kb-ic doc"><FileText size={20} /><small>{ext(a.file.name)}</small></span><span className="flex-grow-1 min-w-0"><b className="truncate d-block">{a.file.name}</b><small>{fmtSize(a.file.size)} · click to download</small></span><Download size={18} /></button>}
            <div className="article-body">{a.body}</div>
            {a.published && <div className="border-top mt-4 pt-3 d-flex align-items-center gap-2 flex-wrap">
              {voted ? <span className="small text-muted">Thanks for the feedback.</span> : <><span className="small fw-semibold">Was this helpful?</span><button className="btn btn-sm btn-light" onClick={() => vote(true)}><ThumbsUp size={14} /> Yes</button><button className="btn btn-sm btn-light" onClick={() => vote(false)}><ThumbsDown size={14} /> No</button></>}
              <Link to="/tickets?new=1" className="btn btn-sm btn-link ms-auto">Still stuck? Raise a ticket</Link>
            </div>}
          </Card>
        </div>
        <div className="col-lg-4">
          <Card title={`More in ${a.category}`}>{related.length ? <ul className="list-plain">{related.map((r) => <li key={r.id}><FileText size={15} className="text-muted flex-shrink-0" /><Link to={`/kb/${r.id}`} className="text-body small">{r.title}</Link></li>)}</ul> : <div className="small text-muted">No other articles in this category.</div>}</Card>
          {!isCustomer && <Card title="Article stats" className="mt-3"><div className="d-flex justify-content-around text-center"><div><div className="fw-bold fs-5 num">{a.views}</div><div className="small text-muted">views</div></div><div><div className="fw-bold fs-5 num text-success">{a.helpfulYes}</div><div className="small text-muted">helpful</div></div><div><div className="fw-bold fs-5 num text-danger">{a.helpfulNo}</div><div className="small text-muted">not helpful</div></div></div></Card>}
        </div>
      </div>
      {editing && <ArticleEditor article={a} categories={(cats.data?.categories || []).map((c) => c.name)} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); reload(); toast('Article updated', 'success'); }} />}
    </>
  );
}
