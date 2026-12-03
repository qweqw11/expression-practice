import React, { useEffect, useRef, useState } from 'react';
import { AudioLines, ArrowDownToLine, FileText, LoaderCircle, Upload, Square, Target } from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { ResumeImport } from './resume-import';
import { SpeechAnalysis, EvidenceList } from './speech-analysis';
import { SessionReviewPanel } from './session-review-panel';
import { decodeInterviewFile, interviewClip } from '../review-audio';
import { pcmToWav } from '../audio';
import { MAX_RESUME_CHARS } from '../../shared-resume';
import {
  chunkWindows,
  transcriptRows,
  selectAnswer,
  precedingQuestion,
  reviewSnapshot,
  clipWordsForRow,
  buildSessionPayload,
  sessionReviewSnapshot,
  REVIEW_STORAGE,
  SESSION_REVIEW_STORAGE,
  MAX_SESSION_CHARS,
  MAX_SESSION_SPEECH,
} from '../../shared-review';

const stamp = (ms) => `${Math.floor(ms / 60000)}:${(ms / 1000 % 60).toFixed(1).padStart(4, '0')}`;
function loadReviews() {
  try {
    const value = JSON.parse(localStorage.getItem(REVIEW_STORAGE) || '[]');
    return Array.isArray(value) ? value.filter((item) => item?.id && item.report?.practice?.action && Array.isArray(item.selection?.rows)).slice(0, 20) : [];
  } catch { return []; }
}
function loadSessionReviews() {
  try {
    const value = JSON.parse(localStorage.getItem(SESSION_REVIEW_STORAGE) || '[]');
    return Array.isArray(value) ? value.filter((item) => item?.id && item.overview?.summary && Array.isArray(item.overview?.groups)).slice(0, 20) : [];
  } catch { return []; }
}
function exportJson(filename, data) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = filename; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function readJson(response) {
  let result;
  try { result = await response.json(); } catch { throw new Error('服务返回格式异常，请重试。'); }
  if (!response.ok) throw new Error(result.error || '请求失败，已有转写仍保留。');
  return result;
}
const rowSpeechKey = (row) => `${row.id}:${row.beginMs}:${row.endMs}:${row.rawText}`;

export function ReviewView({
  provider,
  asrApiKey,
  serverConfigured,
  asrServerConfigured,
  onBusyChange,
  openSettings,
  practiceBackground = '',
  practiceRole = '',
  onStartPractice,
}) {
  const [reviewMode, setReviewMode] = useState('session');
  const [source, setSource] = useState(null);
  const [rows, setRows] = useState([]), [selected, setSelected] = useState([]);
  const [resume, setResume] = useState('');
  const [resumeReading, setResumeReading] = useState(false);
  const [resumeReviewPending, setResumeReviewPending] = useState(false);
  const [question, setQuestion] = useState(''), [role, setRole] = useState('');
  const [from, setFrom] = useState('0'), [to, setTo] = useState('0');
  const [progress, setProgress] = useState(null), [emptyWindows, setEmptyWindows] = useState([]);
  const [confirmed, setConfirmed] = useState(false), [sessionConfirmed, setSessionConfirmed] = useState(false), [withSound, setWithSound] = useState(true);
  const [busy, setBusy] = useState(false), [status, setStatus] = useState(''), [error, setError] = useState('');
  const [analysis, setAnalysis] = useState(null), [analysisError, setAnalysisError] = useState('');
  const [speechCache, setSpeechCache] = useState({});
  const [reviews, setReviews] = useState(loadReviews);
  const [sessionReviews, setSessionReviews] = useState(loadSessionReviews);
  const [storageError, setStorageError] = useState('');
  const [activeReport, setActiveReport] = useState(null);
  const [activeSession, setActiveSession] = useState(null);
  const [loadingGroupId, setLoadingGroupId] = useState('');

  const player = useRef(null), reportPlayer = useRef(null), task = useRef(null), job = useRef(null), urls = useRef([]), clipUrls = useRef(new Map());
  const ready = asrServerConfigured || Boolean(asrApiKey.trim());
  const modelReady = serverConfigured || Boolean(provider.apiKey.trim());

  useEffect(() => { onBusyChange(busy || resumeReading); }, [busy, resumeReading, onBusyChange]);
  useEffect(() => {
    try { localStorage.setItem(REVIEW_STORAGE, JSON.stringify(reviews.map(reviewSnapshot))); setStorageError(''); }
    catch { setStorageError('浏览器无法保存复盘记录，请点击导出。'); }
  }, [reviews]);
  useEffect(() => {
    try { localStorage.setItem(SESSION_REVIEW_STORAGE, JSON.stringify(sessionReviews.map(sessionReviewSnapshot))); setStorageError(''); }
    catch { setStorageError('浏览器无法保存整场复盘记录，请点击导出。'); }
  }, [sessionReviews]);
  useEffect(() => () => { task.current?.abort(); urls.current.forEach(URL.revokeObjectURL); }, []);

  function keepUrl(blob) { const url = URL.createObjectURL(blob); urls.current.push(url); return url; }
  function changeRows(next) {
    setRows(next);
    setConfirmed(false);
    setSessionConfirmed(false);
    setAnalysis(null);
    setAnalysisError('');
  }
  function jump(ms) {
    if (!player.current || !Number.isFinite(ms)) return;
    player.current.currentTime = ms / 1000;
    player.current.play().catch(() => setError('请先点击播放器播放，再定位回听。'));
  }
  function jumpReport(ms) {
    if (!reportPlayer.current || !Number.isFinite(ms)) return;
    reportPlayer.current.currentTime = ms / 1000;
    reportPlayer.current.play().catch(() => setError('请先点击本题播放器播放，再定位回听。'));
  }
  function beginTask() {
    if (task.current) return null;
    const controller = new AbortController(); task.current = controller; setBusy(true); setError(''); return controller;
  }
  function endTask(controller) { if (task.current === controller) { task.current = null; setBusy(false); } }

  async function upload(file) {
    if (!file) return;
    const controller = beginTask(); if (!controller) return;
    setStatus('正在本机读取录音…');
    try {
      const audio = await decodeInterviewFile(file);
      controller.signal.throwIfAborted();
      urls.current.forEach(URL.revokeObjectURL); urls.current = []; clipUrls.current.clear();
      const next = { ...audio, id: crypto.randomUUID(), fileName: file.name, url: keepUrl(pcmToWav(audio.bytes)) };
      setSource(next); setRows([]); setSelected([]); setQuestion(''); setFrom('0'); setTo(String(Math.floor(audio.durationMs) / 1000));
      setConfirmed(false); setSessionConfirmed(false); setAnalysis(null); setAnalysisError('');
      setSpeechCache({}); setActiveReport(null); setActiveSession(null); setProgress(null); setEmptyWindows([]); job.current = null;
      setStatus('录音已读取。可转写整段，也可先填写起止秒数。');
    } catch (e) { setError(controller.signal.aborted ? '读取已取消，原录音仍保留。' : e.message); setStatus(''); }
    finally { endTask(controller); }
  }

  async function transcribe() {
    if (!source) return;
    if (!ready) { setError('请先在模型设置连接语音识别。'); openSettings(); return; }
    const controller = beginTask(); if (!controller) return;
    try {
      if (!job.current) {
        const beginMs = Number(from) * 1000, endMs = Number(to) * 1000;
        if (!Number.isFinite(beginMs) || !Number.isFinite(endMs) || beginMs < 0 || endMs <= beginMs || endMs > source.durationMs + 0.1) throw new Error('请填写录音内有效的起止秒数。');
        job.current = { windows: chunkWindows(endMs - beginMs).map((w) => ({ beginMs: beginMs + w.beginMs, endMs: beginMs + w.endMs })), next: 0 };
      }
      const current = job.current;
      for (; current.next < current.windows.length; current.next++) {
        controller.signal.throwIfAborted();
        const window = current.windows[current.next];
        setStatus(`转写第 ${current.next + 1} / ${current.windows.length} 段（${stamp(window.beginMs)}—${stamp(window.endMs)}）…`);
        setProgress({ done: current.next, total: current.windows.length });
        const pcm = interviewClip(source.bytes, window.beginMs, window.endMs);
        const result = await readJson(await fetch('/api/asr', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            audio: pcm.audio, sampleRate: pcm.sampleRate, transcriptOnly: true, allowEmpty: true,
            ...(asrApiKey.trim() ? { apiKey: asrApiKey.trim() } : {}),
          }),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(pcm.durationMs + 60000)]),
        }));
        controller.signal.throwIfAborted();
        const additions = transcriptRows(result, window, current.next);
        setRows((all) => [...all, ...additions]);
        if (!additions.length) setEmptyWindows((all) => [...all, window]);
        setProgress({ done: current.next + 1, total: current.windows.length });
      }
      setStatus('所选范围已转写。请回听并核对说话人标记，再生成复盘。');
    } catch (e) {
      setError(controller.signal.aborted ? '转写已取消；已完成片段保留，点击继续可从未完成段重试。' : e.name === 'TimeoutError' ? '本段转写超时；已完成片段保留，可以继续重试。' : e.message);
      setStatus('转写未全部完成，尚未处理的录音不会参与复盘。');
    } finally { endTask(controller); }
  }

  function resetRange() {
    setRows([]); setSelected([]); setQuestion(''); setConfirmed(false); setSessionConfirmed(false);
    setAnalysis(null); setAnalysisError(''); setSpeechCache({}); setProgress(null); setEmptyWindows([]); job.current = null;
    setStatus('请设置新的转写范围；已生成的复盘记录仍保留。');
  }

  let selection, selectionError;
  try { selection = source ? selectAnswer(rows, selected, source.durationMs) : null; }
  catch (e) { selectionError = e.message; }

  async function soundFor(pcm, picked, controller, onUpdate = setAnalysis) {
    const response = await fetch('/api/speech-analysis', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audio: pcm.audio, sampleRate: pcm.sampleRate,
        transcript: { rawText: picked.rawText, words: picked.words },
        ...(asrApiKey.trim() ? { apiKey: asrApiKey.trim() } : {}),
      }),
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(105000)]),
    });
    if (!response.ok) await readJson(response);
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let buffer = '', latest = null, complete = false;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        if (buffer.length > 1024 * 1024) throw new Error('声音分析响应过长。');
        const lines = buffer.split('\n'); buffer = lines.pop();
        for (const line of lines.filter(Boolean)) {
          const event = JSON.parse(line);
          if (event.analysis) { latest = event.analysis; onUpdate?.(latest); }
          if (event.type === 'complete') complete = true;
          if (event.type === 'error') throw new Error(event.error);
        }
        if (done) break;
      }
      if (!complete) throw new Error('声音分析未完整返回。');
      return { analysis: latest };
    } catch (e) {
      if (controller.signal.aborted) throw e;
      if (latest) latest = {
        ...latest, status: 'partial', components: Object.fromEntries(Object.entries(latest.components)
          .map(([id, c]) => [id, c.status === 'pending' ? { ...c, status: 'failed', message: '声音观察未完成。' } : c])),
      };
      return { analysis: latest, error: '声音观察未完整返回；仅使用已完成依据，不影响文字复盘。' };
    } finally { reader.releaseLock(); }
  }

  async function review() {
    if (!source || !selection || !confirmed) return;
    if (!modelReady) { setError('请先连接文字模型。'); openSettings(); return; }
    const controller = beginTask(); if (!controller) return;
    const picked = selection;
    setAnalysis(null); setAnalysisError('');
    try {
      const pcm = interviewClip(source.bytes, picked.beginMs, picked.endMs);
      let sound = null, soundError = '';
      if (withSound) {
        setStatus('正在分析本人回答的局部语速、停顿与声音观察…');
        try { const result = await soundFor(pcm, picked, controller); sound = result.analysis; soundError = result.error || ''; }
        catch (e) { if (controller.signal.aborted) throw e; soundError = '声音分析失败；本次只进行文字复盘，不判断语气或情绪。'; }
        controller.signal.throwIfAborted(); setAnalysis(sound); setAnalysisError(soundError);
      }
      setStatus('正在结合题目、已核对回答及已完成声音依据生成复盘…');
      const report = await readJson(await fetch('/api/review', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          input: { confirmed: true, question, role, beginMs: picked.beginMs, endMs: picked.endMs, rows: picked.rows, analysis: sound },
          provider,
        }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(75000)]),
      }));
      controller.signal.throwIfAborted();
      const record = reviewSnapshot({
        id: crypto.randomUUID(), createdAt: new Date().toISOString(), fileName: source.fileName,
        durationMs: source.durationMs, question, role, selection: picked, report, analysis: sound, analysisError: soundError,
      });
      const displayed = { ...record, audioUrl: keepUrl(pcm.playbackBlob) };
      clipUrls.current.set(record.id, displayed.audioUrl);
      setActiveReport(displayed); setReviews((all) => [record, ...all].slice(0, 20));
      setStatus('本题复盘已生成。可回听依据，也可选择同一录音中的下一题。');
    } catch (e) { setError(controller.signal.aborted ? '复盘已取消，转写与已生成记录仍保留。' : e.name === 'TimeoutError' ? '复盘超时，转写仍保留，可以重试。' : e.message); setStatus('未生成新的复盘记录。'); }
    finally { endTask(controller); }
  }

  function saveSessionRecord(nextRecord) {
    setActiveSession(nextRecord);
    const snap = sessionReviewSnapshot(nextRecord);
    setSessionReviews((all) => [snap, ...all.filter((item) => item.id !== snap.id)].slice(0, 20));
  }

  async function runSessionOverview() {
    if (!source || !sessionConfirmed || resumeReading || resumeReviewPending) return;
    if (!modelReady) { setError('请先在模型设置连接文字模型。'); openSettings(); return; }
    let basePayload;
    try {
      basePayload = buildSessionPayload({ task: 'overview', resume, role, durationMs: source.durationMs, rows });
    } catch (e) { setError(e.message); return; }

    const controller = beginTask(); if (!controller) return;
    try {
      const candidateRows = basePayload.rows.filter((row) => row.speaker === 'candidate').slice(0, MAX_SESSION_SPEECH);
      const nextCache = { ...speechCache };
      const speechList = [];
      let partialFailures = 0;

      if (withSound) {
        for (let i = 0; i < candidateRows.length; i++) {
          controller.signal.throwIfAborted();
          const row = candidateRows[i];
          const sourceRow = rows.find((item) => item.id === row.id) || row;
          const key = rowSpeechKey(sourceRow);
          let analysisResult = nextCache[key];
          if (!analysisResult) {
            setStatus(`正在分析本人第 ${i + 1} / ${candidateRows.length} 段回答的声音表现…`);
            try {
              const pcm = interviewClip(source.bytes, row.beginMs, row.endMs);
              const res = await soundFor(pcm, { rawText: row.rawText, words: clipWordsForRow(sourceRow) }, controller, null);
              if (res.analysis) { analysisResult = res.analysis; nextCache[key] = analysisResult; }
              else partialFailures += 1;
            } catch (e) {
              if (controller.signal.aborted) throw e;
              partialFailures += 1;
            }
          }
          if (analysisResult) speechList.push({ rowId: row.id, analysis: analysisResult });
        }
        setSpeechCache(nextCache);
      }

      controller.signal.throwIfAborted();
      setStatus('正在结合简历与整场双方问答归组并提炼优先改进点…');
      const payload = buildSessionPayload({
        task: 'overview',
        resume,
        role,
        durationMs: source.durationMs,
        rows: basePayload.rows,
        speech: speechList,
      });
      const overview = await readJson(await fetch('/api/review', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: payload, provider }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(85000)]),
      }));
      controller.signal.throwIfAborted();
      const nextSession = {
        id: crypto.randomUUID(),
        sourceId: source.id,
        createdAt: new Date().toISOString(),
        fileName: source.fileName,
        durationMs: source.durationMs,
        role,
        resume,
        rows: payload.rows,
        speech: payload.speech,
        overview,
        detailsByGroupId: {},
        practice: null,
      };
      saveSessionRecord(nextSession);
      setStatus(partialFailures > 0
        ? `整场复盘概览已生成（${partialFailures} 段声音分析未完成，仅使用已完成依据）。`
        : '整场复盘概览已生成。可点击优先问题开始练习，或按需展开逐题详情。');
    } catch (e) {
      setError(controller.signal.aborted ? '整场复盘已取消，转写仍保留。' : e.name === 'TimeoutError' ? '整场复盘超时，转写仍保留，请重试。' : e.message);
      setStatus('未生成整场复盘。');
    } finally { endTask(controller); }
  }

  async function expandSessionDetail(group) {
    if (!activeSession || activeSession.detailsByGroupId?.[group.id]) return;
    if (!modelReady) { setError('请先在模型设置连接文字模型。'); openSettings(); return; }
    const controller = beginTask(); if (!controller) return;
    setLoadingGroupId(group.id);
    try {
      setStatus(`正在分析「${group.title}」的初答与追问详情…`);
      const payload = buildSessionPayload({
        task: 'detail',
        resume: activeSession.resume,
        role: activeSession.role,
        durationMs: activeSession.durationMs,
        rows: activeSession.rows,
        speech: activeSession.speech || [],
        expanded: true,
        selectedGroup: group,
      });
      const detail = await readJson(await fetch('/api/review', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: payload, provider }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(75000)]),
      }));
      controller.signal.throwIfAborted();
      const updated = {
        ...activeSession,
        detailsByGroupId: { ...(activeSession.detailsByGroupId || {}), [group.id]: detail },
      };
      saveSessionRecord(updated);
      setStatus(`已加载「${group.title}」逐题详情。`);
    } catch (e) {
      setError(controller.signal.aborted ? '详情分析已取消。' : e.name === 'TimeoutError' ? '详情分析超时，请重试。' : e.message);
      setStatus('');
    } finally { setLoadingGroupId(''); endTask(controller); }
  }

  async function requestSessionPractice(issue, referenceRequested = false) {
    if (!activeSession || !issue) return;
    if (!modelReady) { setError('请先在模型设置连接文字模型。'); openSettings(); return; }
    const controller = beginTask(); if (!controller) return;
    try {
      setStatus(referenceRequested ? '正在整理原题已知事实的参考表达…' : '正在围绕选中问题生成同考点新题…');
      const payload = buildSessionPayload({
        task: 'practice',
        resume: activeSession.resume,
        role: activeSession.role,
        durationMs: activeSession.durationMs,
        rows: activeSession.rows,
        speech: activeSession.speech || [],
        trainingRequested: true,
        referenceRequested,
        groups: activeSession.overview.groups,
        selectedIssue: issue,
      });
      const result = await readJson(await fetch('/api/review', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: payload, provider }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(75000)]),
      }));
      controller.signal.throwIfAborted();
      saveSessionRecord({ ...activeSession, practice: result });
      setStatus(referenceRequested ? '已补充原题参考表达，请核对事实。' : '已生成同考点新题，可以直接进入语音陪练回答。');
    } catch (e) {
      setError(controller.signal.aborted ? '生成练习题已取消。' : e.name === 'TimeoutError' ? '生成练习题超时，请重试。' : e.message);
      setStatus('');
    } finally { endTask(controller); }
  }

  const report = activeReport?.report;
  const complete = progress && progress.done === progress.total;
  const candidateRows = rows.filter((row) => row.speaker === 'candidate');
  const interviewerRows = rows.filter((row) => row.speaker === 'interviewer');
  const unknownRows = rows.filter((row) => row.speaker === 'unknown');
  const totalSessionChars = rows.reduce((sum, row) => sum + row.text.trim().length + (row.rawText || '').length, 0);
  const sessionPlayable = Boolean(source && activeSession && activeSession.sourceId === source.id);

  return <div className="review-workspace">
    <div className="practice-heading">
      <div><span className="section-kicker">从已经发生的面试中练一题</span><h1>面试录音复盘</h1></div>
      <AudioLines size={26} />
    </div>
    <p className="review-intro">支持「简历＋整场问答复盘」（归组找重点后练同考点新题）与「单题选段复盘」。</p>

    <div className="mode-switch review-mode-switch" role="tablist" aria-label="复盘方式">
      <Button
        type="button"
        role="tab"
        aria-selected={reviewMode === 'session'}
        variant={reviewMode === 'session' ? 'default' : 'ghost'}
        disabled={busy}
        onClick={() => setReviewMode('session')}
      >
        整场问答复盘（含简历）
      </Button>
      <Button
        type="button"
        role="tab"
        aria-selected={reviewMode === 'clip'}
        variant={reviewMode === 'clip' ? 'default' : 'ghost'}
        disabled={busy}
        onClick={() => setReviewMode('clip')}
      >
        单题选段复盘
      </Button>
    </div>

    {reviewMode === 'session' && (
      <section className="review-card" aria-labelledby="review-resume-title">
        <div className="review-result-heading">
          <h2 id="review-resume-title"><FileText size={17} style={{ display: 'inline', verticalAlign: 'text-bottom', marginRight: 6 }} />1. 简历与岗位背景（选填）</h2>
          {practiceBackground.trim() && resume.trim() !== practiceBackground.trim() && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || resumeReading}
              onClick={() => {
                setResume(practiceBackground);
                if (!role.trim() && practiceRole.trim()) setRole(practiceRole);
              }}
            >
              导入练习页背景
            </Button>
          )}
        </div>
        <ResumeImport
          idPrefix="review-"
          background={resume}
          disabled={busy}
          reading={resumeReading}
          setReading={setResumeReading}
          setReviewPending={setResumeReviewPending}
          onApply={(text) => setResume(text)}
        />
        <label className="review-field">
          简历或项目背景（可补充或修改，复盘时结合问答核对；不作为事实裁判）
          <Textarea
            value={resume}
            maxLength={MAX_RESUME_CHARS}
            disabled={busy || resumeReading}
            onChange={(e) => setResume(e.target.value)}
            placeholder="上传简历后文字会显示在这里，也可以直接粘贴本次面试对应的简历内容。"
          />
        </label>
        <div className="background-meta">
          <span>{resumeReviewPending ? '请先核对并使用上方简历，或放弃识别' : '可留空；提供后能提示简历与口述差异'}</span>
          <span>{resume.length.toLocaleString()} / {MAX_RESUME_CHARS.toLocaleString()}</span>
        </div>
        <label className="review-field">
          目标岗位（选填）
          <Input value={role} maxLength={200} disabled={busy} onChange={(e) => setRole(e.target.value)} placeholder="例如：AI 产品经理" />
        </label>
      </section>
    )}

    <section className="review-card" aria-labelledby="review-upload-title">
      <h2 id="review-upload-title">{reviewMode === 'session' ? '2. 上传与转写面试录音' : '1. 上传与转写'}</h2>
      <label className="review-upload">
        <Upload size={20} />
        <span>
          {source ? '更换录音' : '选择面试录音'}
          <small>WAV / MP3 / M4A / AAC / OGG / WebM / FLAC · 最多 100 MB、30 分钟，编码支持以浏览器解码结果为准</small>
        </span>
        <input type="file" aria-label="上传面试录音" accept=".wav,.mp3,.m4a,.aac,.ogg,.webm,.flac" disabled={busy} onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
      </label>
      <p className="transcript-hint">读取和转换在本机进行；点击转写后，所选音频发给百炼。生成复盘时，文字和已完成依据发给文字模型；勾选声音分析还会把本人片段发给音频模型。</p>
      {source && <>
        <p className="review-file-name">{source.fileName} · {stamp(source.durationMs)}</p>
        <audio ref={player} controls src={source.url} aria-label="上传录音回放" />
        <div className="review-range">
          <label>起点（秒）<Input type="number" min="0" step="0.1" value={from} onChange={(e) => setFrom(e.target.value)} disabled={busy || Boolean(job.current)} /></label>
          <label>终点（秒）<Input type="number" min="0" step="0.1" value={to} onChange={(e) => setTo(e.target.value)} disabled={busy || Boolean(job.current)} /></label>
          <Button onClick={transcribe} disabled={busy || complete}>{job.current && !complete ? '继续转写' : '开始转写'}</Button>
          {job.current && <Button variant="ghost" onClick={resetRange} disabled={busy}>重新选择范围</Button>}
        </div>
        <p className="transcript-hint">每段最多 2 分钟，逐段处理；等待可能接近所选时长。分段边界的断句需回听核对，不做自动说话人识别。</p>
      </>}
      {progress && <><progress aria-label="转写进度" max={progress.total} value={progress.done} /><p className="transcript-hint">已完成 {progress.done} / {progress.total} 段{complete ? '' : '；未完成部分不会参与复盘'}</p></>}
      {emptyWindows.length > 0 && <p className="review-warning">这些窗口未识别到文字：{emptyWindows.map((w) => `${stamp(w.beginMs)}—${stamp(w.endMs)}`).join('、')}。可能没有语音，也可能漏识别，请回听核对。</p>}
    </section>

    {rows.length > 0 && <section className="review-card" aria-labelledby="review-speaker-title">
      <h2 id="review-speaker-title">
        {reviewMode === 'session' ? '3. 核对说话人与转写文字' : '2. 核对说话人，选择本人回答'}
      </h2>
      <p className="transcript-hint">
        系统不猜谁是你。先将每段标记为「我 / 面试官 / 不分析」；若一句混入两个人的声音，请回上方重新截取范围转写，只改文字不能去掉别人的声音。
      </p>
      <div className="review-rows">{rows.map((row, index) => <article className={`review-row ${row.speaker === 'candidate' ? 'is-candidate' : row.speaker === 'interviewer' ? 'is-interviewer' : ''}`} key={row.id}>
        <div className="review-row-heading">
          {reviewMode === 'clip' ? (
            <label>
              <input
                type="checkbox"
                aria-label={`选择片段${index + 1}`}
                checked={selected.includes(row.id)}
                disabled={busy || row.speaker !== 'candidate'}
                onChange={(e) => { setSelected((all) => e.target.checked ? [...all, row.id] : all.filter((id) => id !== row.id)); setConfirmed(false); setAnalysis(null); }}
              />
              片段 {index + 1}
            </label>
          ) : (
            <span className="review-row-index">片段 {index + 1}</span>
          )}
          <button type="button" className="review-time" disabled={busy} onClick={() => jump(row.beginMs)}>{stamp(row.beginMs)}—{stamp(row.endMs)} · 回听</button>
          <select
            aria-label={`片段${index + 1}说话人`}
            value={row.speaker}
            disabled={busy}
            onChange={(e) => {
              const speaker = e.target.value;
              changeRows(rows.map((r) => r.id === row.id ? { ...r, speaker } : r));
              if (speaker !== 'candidate') setSelected((all) => all.filter((id) => id !== row.id));
            }}
          >
            <option value="unknown">待核对</option>
            <option value="candidate">我</option>
            <option value="interviewer">面试官</option>
            <option value="ignore">不分析</option>
          </select>
        </div>
        <Textarea aria-label={`片段${index + 1}文字`} value={row.text} maxLength={12000} disabled={busy} onChange={(e) => changeRows(rows.map((r) => r.id === row.id ? { ...r, text: e.target.value } : r))} />
        {row.text !== row.rawText && <p className="transcript-hint">文字已修改；声音时间仍只对应原始转写。</p>}
        {row.timing === 'window' && <p className="review-warning">接口未提供句子时间；这里是处理窗口范围，须回听后确认本人范围。</p>}
        <details className="transcript-details"><summary>原始转写</summary><p>{row.rawText}</p></details>
      </article>)}</div>

      {reviewMode === 'session' ? (
        <>
          <div className="review-selection">
            <strong>
              已标「我」{candidateRows.length} 段 · 「面试官」{interviewerRows.length} 段 · 「待核对」{unknownRows.length} 段
            </strong>
            <span>总字符 {totalSessionChars.toLocaleString()} / {MAX_SESSION_CHARS.toLocaleString()}</span>
          </div>
          {interviewerRows.length === 0 && candidateRows.length > 0 && (
            <p className="review-warning">
              提示：当前尚未标出「面试官」片段。整场复盘会按“主问＋追问＋本人回答”归组；如果录音中只有你的回答，可切换上方「单题选段复盘」，或将提问段落标为「面试官」。
            </p>
          )}
          <label className="review-confirm">
            <input type="checkbox" checked={sessionConfirmed} disabled={busy || !candidateRows.length} onChange={(e) => setSessionConfirmed(e.target.checked)} />
            我已回听并核对「我 / 面试官 / 不分析」标记与文字，确认未将他人语音标为本人。
          </label>
          <label className="review-confirm">
            <input type="checkbox" checked={withSound} disabled={busy} onChange={(e) => setWithSound(e.target.checked)} />
            同时分析本人回答的声音表现（逐段计算局部语速、停顿与音频观察；不勾选则只分析内容与组织）
          </label>
          <Button onClick={runSessionOverview} disabled={busy || resumeReading || resumeReviewPending || !sessionConfirmed || !candidateRows.length}>
            <Target size={16} />生成整场复盘概览
          </Button>
        </>
      ) : (
        <>
          <div className="review-selection">
            <strong>{selection ? `已选 ${stamp(selection.beginMs)}—${stamp(selection.endMs)}` : selectionError}</strong>
            <Button variant="outline" disabled={busy || !rows.some((r) => r.speaker === 'candidate')} onClick={() => { setSelected(rows.filter((r) => r.speaker === 'candidate').map((r) => r.id)); setConfirmed(false); }}>选择全部本人片段</Button>
          </div>
          <label className="review-field">目标岗位（选填）<Input value={role} maxLength={200} disabled={busy} onChange={(e) => setRole(e.target.value)} placeholder="例如：AI 产品经理实习" /></label>
          <label className="review-field">面试官的问题（可补充）<Textarea value={question} maxLength={2000} disabled={busy} onChange={(e) => setQuestion(e.target.value)} placeholder="粘贴或写下本题；不知道原题时可留空，系统只判断表达清晰度。" /></label>
          <Button variant="ghost" disabled={busy || !selected.length || !precedingQuestion(rows, selected)} onClick={() => setQuestion(precedingQuestion(rows, selected))}>使用前文已核对的面试官提问</Button>
          <label className="review-confirm"><input type="checkbox" checked={confirmed} disabled={busy || !selection} onChange={(e) => setConfirmed(e.target.checked)} />我已回听，所选原音只有我自己的这一题回答，转写文字已核对。</label>
          <label className="review-confirm"><input type="checkbox" checked={withSound} disabled={busy} onChange={(e) => setWithSound(e.target.checked)} />同时分析声音（不勾选则只反馈文字内容与逻辑）</label>
          <Button onClick={review} disabled={busy || !selection || !confirmed}><Target size={16} />生成本题复盘</Button>
          {analysis && !report && <SpeechAnalysis analysis={analysis} error={analysisError} jump={(ms) => jump((selection?.beginMs || 0) + ms)} playable={Boolean(source)} />}
        </>
      )}
    </section>}

    {(status || busy) && <div className="review-status" role="status">{busy && <LoaderCircle size={16} className="spin" />}<span>{status}</span>{busy && <Button variant="ghost" size="sm" onClick={() => task.current?.abort()}><Square size={12} />取消</Button>}</div>}
    {error && <p className="review-warning" role="alert">{error}</p>}
    {storageError && <p className="review-warning" role="alert">{storageError}</p>}

    {reviewMode === 'session' && activeSession && (
      <SessionReviewPanel
        session={activeSession}
        playable={sessionPlayable}
        busy={busy}
        loadingGroupId={loadingGroupId}
        modelReady={modelReady}
        jump={jump}
        onExport={() => exportJson(`整场面试复盘-${activeSession.createdAt.slice(0, 10)}.json`, sessionReviewSnapshot(activeSession))}
        onExpandDetail={expandSessionDetail}
        onRequestPractice={requestSessionPractice}
        onStartVoicePractice={(payload) => {
          if (!modelReady) { setError('请先在模型设置连接文字模型。'); openSettings(); return; }
          onStartPractice?.(payload);
        }}
        onFinishPractice={() => {
          saveSessionRecord({ ...activeSession, practice: null });
          setStatus('已结束本轮复盘练习；记录已保存，可在下方继续查看或导出。');
        }}
      />
    )}

    {reviewMode === 'clip' && activeReport && <section className="review-card review-result" aria-labelledby="review-result-title">
      <div className="review-result-heading"><h2 id="review-result-title">本题复盘</h2><Button variant="outline" onClick={() => exportJson(`面试录音复盘-${activeReport.createdAt.slice(0, 10)}.json`, reviewSnapshot(activeReport))}><ArrowDownToLine size={15} />导出</Button></div>
      <p className="transcript-hint">{activeReport.fileName} · 原录音 {stamp(activeReport.selection.beginMs)}—{stamp(activeReport.selection.endMs)}</p>
      <p><strong>题目：</strong>{activeReport.question || '未提供原题；仅评价表达清晰度'}</p>
      <p className="review-assessment">{{ clear: '内容已讲清', gap: '有一处问题待练', insufficient: '信息不足，保留判断' }[report.assessment]}</p>
      <details className="transcript-details"><summary>本次使用的本人回答</summary>{activeReport.selection.rows.map((row) => <p key={row.id}>{row.text}</p>)}</details>
      {activeReport.audioUrl ? <audio ref={reportPlayer} controls src={activeReport.audioUrl} aria-label="本次复盘本人片段" /> : <p className="transcript-hint">这是保存的文字记录；音频未保留，不能回听。</p>}
      {activeReport.analysis && <p className="transcript-hint">下方声音时间从本题片段的 0 秒开始；原录音起点为 {stamp(activeReport.selection.beginMs)}。</p>}
      <p>{report.summary}</p>
      {report.contentFeedback && <div className="feedback-panel"><strong>内容与逻辑</strong><blockquote>{report.contentFeedback.quote}</blockquote><p>{report.contentFeedback.problem}</p><p>{report.contentFeedback.suggestion}</p></div>}
      {report.speechFeedback && <div className="feedback-panel sound-feedback"><strong>声音反馈 · 先回听核对</strong><p>{report.speechFeedback.observation}</p><EvidenceList evidence={report.speechFeedback.evidence || []} jump={jumpReport} playable={Boolean(activeReport.audioUrl)} /></div>}
      {!report.speechFeedback && <p className="transcript-hint">本次未生成需优先修改的声音反馈。{activeReport.analysisError || (!activeReport.analysis ? '未提供声音分析依据。' : '已完成的声音依据可在下方回听核对。')}</p>}
      {activeReport.analysis && <SpeechAnalysis analysis={activeReport.analysis} error={activeReport.analysisError} jump={jumpReport} playable={Boolean(activeReport.audioUrl)} />}
      {report.referenceAnswer && <details className="transcript-details"><summary>参考表达 · 请核对事实</summary><p className="review-reference">{report.referenceAnswer}</p></details>}
      <div className="action-callout"><span>下一次先练这一点</span><p>{report.practice.action}</p></div><p className="check-callout">检查：{report.practice.check}</p>
    </section>}

    {reviewMode === 'session' ? (
      <section className="review-card" aria-labelledby="session-history-title">
        <h2 id="session-history-title">整场复盘记录 · {sessionReviews.length}</h2>
        <p className="transcript-hint">独立于陪练与单题记录，当前浏览器保存最近 20 场文字复盘；音频仅在页面内存，刷新后不保留。导出文件不含音频或密钥。</p>
        {!sessionReviews.length ? <p className="transcript-hint">尚未生成整场复盘。</p> : sessionReviews.map((record) => (
          <article className="review-record" key={record.id}>
            <div>
              <strong>{record.role || '整场面试复盘'} · {record.overview.groups.length} 题</strong>
              <p>{record.fileName} · {stamp(record.durationMs)} · 优先问题 {record.overview.priorities.length} 处 · {new Date(record.createdAt).toLocaleString('zh-CN')}</p>
            </div>
            <div>
              <Button variant="ghost" disabled={busy} onClick={() => setActiveSession(record)}>查看</Button>
              <Button variant="ghost" onClick={() => exportJson(`整场面试复盘-${record.createdAt.slice(0, 10)}.json`, sessionReviewSnapshot(record))} aria-label="导出整场复盘记录"><ArrowDownToLine size={16} /></Button>
            </div>
          </article>
        ))}
      </section>
    ) : (
      <section className="review-card" aria-labelledby="review-history-title"><h2 id="review-history-title">单题复盘记录 · {reviews.length}</h2><p className="transcript-hint">独立于陪练记录，当前浏览器保存最近 20 题文字与反馈；音频、整段转写草稿仅在页面内存，刷新后丢失。导出文件不含音频或密钥。</p>
        {!reviews.length ? <p className="transcript-hint">尚未生成单题复盘。</p> : reviews.map((record) => <article className="review-record" key={record.id}><div><strong>{record.question || '未提供原题的表达复盘'}</strong><p>{record.fileName} · {stamp(record.selection.beginMs)}—{stamp(record.selection.endMs)} · {new Date(record.createdAt).toLocaleString('zh-CN')}</p></div><div><Button variant="ghost" disabled={busy} onClick={() => setActiveReport({ ...record, audioUrl: clipUrls.current.get(record.id) })}>查看</Button><Button variant="ghost" onClick={() => exportJson(`面试录音复盘-${record.createdAt.slice(0, 10)}.json`, reviewSnapshot(record))} aria-label="导出复盘记录"><ArrowDownToLine size={16} /></Button></div></article>)}</section>
    )}
  </div>;
}
