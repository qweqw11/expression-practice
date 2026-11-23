import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowDownToLine, ArrowRight, AudioLines, Check, ChevronRight, CircleHelp, FileText, History, Lightbulb, LoaderCircle, MessageCircle, Mic, Plus, RotateCcw, Send, Settings2, Square, Target, X } from 'lucide-react';
import { DEMO_ANSWERS, DEMO_BACKGROUND } from '../shared-demo.js';
import { recordingToPcm } from './audio.js';
import './style.css';

const STORAGE = 'expression-practice.records.v1';
const stages = { answer: '初次回答', followup: '补充细节', retry: '重新回答', transfer: '换题练习', complete: '本轮结束' };
const steps = ['提供背景', '回答与追问', '重答与换题'];
function loadRecords() {
  try { const data = JSON.parse(localStorage.getItem(STORAGE) || '[]'); return Array.isArray(data) ? data.filter((r) => r?.id && Array.isArray(r.messages)) : []; }
  catch { return []; }
}
function serializable(session) {
  return { ...session, messages: session.messages.map(({ audioUrl, ...message }) => message) };
}
function formatDate(date) { return new Date(date).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }); }
function downloadRecord(session) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(serializable(session), null, 2)], { type: 'application/json' }));
  const anchor = document.createElement('a');
  anchor.href = url; anchor.download = `表达练习-${session.id.slice(0, 8)}.json`; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function SpeechPlayback({ audioUrl, speech, edited = false, label = '本次回答录音' }) {
  const player = useRef(null);
  const [playError, setPlayError] = useState('');
  const timeLabel = (ms) => ms === null ? '时间缺失' : `${(ms / 1000).toFixed(2)}秒`;
  function jump(ms) {
    if (!player.current || ms === null) return;
    setPlayError('');
    try {
      player.current.currentTime = ms / 1000;
      player.current.play().catch(() => setPlayError('请先点击播放器的播放按钮，再点击字词回听。'));
    } catch { setPlayError('当前录音暂时无法跳转，请使用播放器回听。'); }
  }
  return <div className="speech-playback">
    {audioUrl && <audio ref={player} controls src={audioUrl} aria-label={label} />}
    {speech && <details className="transcript-details"><summary>原始转写与时间定位{edited ? ' · 文字已修改' : ''}</summary>
      <p className="transcript-hint">{edited ? '下方时间仅对应原始转写，不对应修改后的文字。' : '先回听核对，再提交分析。点击字词可定位录音。'}{!audioUrl ? '录音未保留，当前只能查看时间。' : ''}</p>
      <p className="raw-transcript">{speech.rawText}</p>
      <div className="word-timeline">{speech.words.map((word, index) => <button type="button" key={index} disabled={!audioUrl || word.beginMs === null}
        title={`${timeLabel(word.beginMs)}—${timeLabel(word.endMs)}`} onClick={() => jump(word.beginMs)}>
        <span>{word.text}{word.punctuation}</span><small>{timeLabel(word.beginMs)}</small></button>)}</div>
      {!speech.words.length && <p className="transcript-hint">这次识别未返回字词时间，未补造时间戳。</p>}
      <p className="transcript-hint">时间戳未经人工校准；识别置信度：接口未提供。模型：{speech.model}</p>
    </details>}
    {playError && <p role="status" className="transcript-hint">{playError}</p>}
  </div>;
}

function App() {
  const [page, setPage] = useState('practice');
  const [background, setBackground] = useState('');
  const [role, setRole] = useState('产品经理实习');
  const [mode, setMode] = useState('demo');
  const [provider, setProvider] = useState({ baseUrl: '', model: '', apiKey: '' });
  const [serverConfigured, setServerConfigured] = useState(false);
  const [asrServerConfigured, setAsrServerConfigured] = useState(false);
  const [asrApiKey, setAsrApiKey] = useState('');
  const [transcribing, setTranscribing] = useState(false);
  const [speech, setSpeech] = useState(null);
  const [settings, setSettings] = useState(false);
  const [session, setSession] = useState(null);
  const [records, setRecords] = useState(loadRecords);
  const [answer, setAnswer] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [storageError, setStorageError] = useState('');
  const [audioUrl, setAudioUrl] = useState('');
  const [recording, setRecording] = useState(false);
  const [recordingStarting, setRecordingStarting] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const recorder = useRef(null);
  const stream = useRef(null);
  const urls = useRef([]);
  const bottom = useRef(null);
  const secondsRef = useRef(0);
  const activeRequest = useRef(false);
  const audioBlob = useRef(null);
  const busy = pending || transcribing || recordingStarting;

  useEffect(() => {
    let active = true;
    fetch('/api/health').then((res) => res.json()).then((health) => {
      if (!active) return;
      setAsrServerConfigured(Boolean(health.asrConfigured));
      if (!health.modelConfigured || !health.provider) return;
      setServerConfigured(true);
      setProvider((current) => ({ ...health.provider, ...current,
        baseUrl: current.baseUrl || health.provider.baseUrl, model: current.model || health.provider.model }));
      setMode('api');
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    try { localStorage.setItem(STORAGE, JSON.stringify(records.map(serializable))); setStorageError(''); }
    catch { setStorageError('浏览器无法保存记录，请及时导出本轮。'); }
  }, [records]);
  useEffect(() => { bottom.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, [session?.messages.length]);
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => { secondsRef.current += 1; setSeconds(secondsRef.current); if (secondsRef.current >= 179 && recorder.current?.state === 'recording') recorder.current.stop(); }, 1000);
    return () => clearInterval(timer);
  }, [recording]);
  useEffect(() => () => { stream.current?.getTracks().forEach((track) => track.stop()); urls.current.forEach(URL.revokeObjectURL); }, []);

  function save(next) {
    setSession(next);
    setRecords((all) => [serializable(next), ...all.filter((item) => item.id !== next.id)].slice(0, 30));
  }
  function newSession() {
    if (activeRequest.current || recording) return;
    setSession(null); setAnswer(''); setAudioUrl(''); setSpeech(null); audioBlob.current = null; setError(''); setPage('practice');
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
  async function request(input) {
    const response = await fetch('/api/turn', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input, ...(input.mode === 'api' ? { provider } : {}) }),
      signal: AbortSignal.timeout(70000),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '本轮未完成，请重试。');
    return result;
  }
  async function start() {
    if (activeRequest.current || !background.trim()) return;
    activeRequest.current = true; setPending(true); setError('');
    try {
      const result = await request({ mode, background, role, stage: 'initial' });
      save({ id: crypto.randomUUID(), createdAt: new Date().toISOString(), background, role, mode,
        stage: result.nextStage, question: result.question, target: result.target,
        messages: [{ role: 'assistant', text: result.message, feedback: result.feedback, stage: 'initial' }],
      });
      setAnswer(''); setAudioUrl(''); setSpeech(null); audioBlob.current = null;
    } catch (err) { setError(err.name === 'TimeoutError' ? '请求超时，请重试。背景仍保留。' : err.message); }
    finally { activeRequest.current = false; setPending(false); }
  }
  async function submit() {
    if (!session || !answer.trim() || activeRequest.current || recording) return;
    activeRequest.current = true; setPending(true); setError('');
    const text = answer.trim();
    try {
      const result = await request({ mode: session.mode, background: session.background, role: session.role,
        stage: session.stage, answer: text, history: session.messages.map(({ role: itemRole, text: itemText }) => ({ role: itemRole, text: itemText })),
        question: session.question, target: session.target,
        ...(speech ? { speech: { rawText: speech.rawText, textEdited: text !== speech.rawText,
          model: speech.model, durationMs: speech.durationMs, words: speech.words } } : {}),
      });
      save({ ...session, stage: result.nextStage, question: result.question, target: result.target,
        messages: [...session.messages, { role: 'user', text, audioUrl, stage: session.stage, audioSeconds: audioUrl ? seconds : 0,
          ...(speech ? { speech: { ...speech, textEdited: text !== speech.rawText } } : {}) }, { role: 'assistant', text: result.message, feedback: result.feedback, stage: session.stage }],
      });
      setAnswer(''); setAudioUrl(''); setSpeech(null); audioBlob.current = null; setSeconds(0);
    } catch (err) { setError(err.name === 'TimeoutError' ? '请求超时，回答仍保留。可以重试。' : err.message); }
    finally { activeRequest.current = false; setPending(false); }
  }
  async function transcribe(blob = audioBlob.current) {
    if (!blob || activeRequest.current) return;
    if (!asrApiKey.trim() && !asrServerConfigured) {
      setError('请先在模型设置中填写百炼 API Key。录音仍保留，也可以先手动填写回答。');
      setSettings(true); return;
    }
    activeRequest.current = true; setTranscribing(true); setError('');
    try {
      const pcm = await recordingToPcm(blob);
      const playbackUrl = URL.createObjectURL(pcm.playbackBlob);
      urls.current.push(playbackUrl); setAudioUrl(playbackUrl);
      const response = await fetch('/api/asr', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audio: pcm.audio, sampleRate: pcm.sampleRate, ...(asrApiKey.trim() ? { apiKey: asrApiKey.trim() } : {}) }),
        signal: AbortSignal.timeout(pcm.durationMs + 60000),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '转写失败，录音仍保留，可以重试。');
      setSpeech(result); setAnswer(result.rawText); setSeconds(Math.round(pcm.durationMs / 1000));
    } catch (err) {
      setError(err.name === 'TimeoutError' ? '转写超时，录音仍保留，可以重试。' : err.message);
    } finally { activeRequest.current = false; setTranscribing(false); }
  }
  async function toggleRecord() {
    if (recording) { recorder.current?.stop(); return; }
    if (activeRequest.current) return;
    setError('');
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { setError('当前浏览器无法录音。请使用支持录音的浏览器，或先输入回答。'); return; }
    activeRequest.current = true; setRecordingStarting(true);
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks = [];
      const instance = new MediaRecorder(stream.current);
      let failed = false;
      recorder.current = instance;
      instance.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      instance.onerror = () => { failed = true; setError('录音中断，请重新录制。'); stream.current?.getTracks().forEach((track) => track.stop()); setRecording(false); };
      instance.onstop = () => {
        setRecording(false); stream.current?.getTracks().forEach((track) => track.stop());
        if (failed) return;
        if (!chunks.length) { setError('没有录到声音，请重试。'); return; }
        const blob = new Blob(chunks, { type: instance.mimeType || 'audio/webm' });
        audioBlob.current = blob;
        const url = URL.createObjectURL(blob);
        urls.current.push(url); setAudioUrl(url);
        if (asrApiKey.trim() || asrServerConfigured) void transcribe(blob);
      };
      secondsRef.current = 0; setSeconds(0); setAudioUrl(''); setSpeech(null); setAnswer(''); audioBlob.current = null; instance.start(250); setRecording(true);
    } catch { stream.current?.getTracks().forEach((track) => track.stop()); setError('未能使用麦克风。请在浏览器中允许录音，或先输入回答。'); }
    finally { activeRequest.current = false; setRecordingStarting(false); }
  }
  const step = !session ? 0 : ['retry', 'transfer', 'complete'].includes(session.stage) ? 2 : 1;
  const actualMode = session?.mode || mode;
  const done = session?.stage === 'complete';

  return <div className="app-shell">
    <aside className="sidebar">
      <a className="brand" href="/" aria-label="开口首页"><span className="brand-icon"><AudioLines size={24} /></span><span>开口<small>表达陪练实验室</small></span></a>
      <button className="new-practice" onClick={newSession} disabled={busy || recording}><Plus size={17} />开始新练习</button>
      <nav aria-label="主导航">
        <button className={page === 'practice' ? 'nav-item active' : 'nav-item'} onClick={() => setPage('practice')}><MessageCircle size={18} />练习台{page === 'practice' && <span className="nav-dot" />}</button>
        <button className={page === 'history' ? 'nav-item active' : 'nav-item'} onClick={() => setPage('history')} disabled={recording}><History size={18} />训练记录<span className="count">{records.length}</span></button>
      </nav>
      <div className="sidebar-note"><span className="eyebrow">ONE STEP AT A TIME</span><p>一次，<br />把一个问题说清楚。</p><div className="mini-wave">{[9, 19, 13, 29, 21, 37, 24, 15, 25, 11, 18, 8].map((height, index) => <i key={index} style={{ height }} />)}</div></div>
      <div className="sidebar-bottom"><button className="nav-item" onClick={() => setSettings(true)}><Settings2 size={18} />模型设置</button><div className="version"><span />早期版本 v0.1</div></div>
    </aside>

    <div className="main-shell">
      <header className="topbar"><div className="breadcrumb">我的练习<ChevronRight size={14} /><strong>{page === 'history' ? '训练记录' : '面试表达'}</strong></div><button className={`mode-badge ${actualMode === 'api' ? 'live' : ''}`} onClick={() => setSettings(true)}><span />{actualMode === 'demo' ? '流程演示 · 模型待接入' : 'API 模式 · 按需调用'}<Settings2 size={13} /></button></header>
      <main>
        {page === 'history' ? <>
          <div className="page-heading"><div><span className="eyebrow">YOUR PRACTICE JOURNAL</span><h1>每次开口，都有迹可循。</h1><p>回看具体回答和反馈，保留每一次练习。</p></div><button className="secondary" onClick={newSession}><Plus size={16} />新练习</button></div>
          <p className="storage-note"><CircleHelp size={14} />记录保存在当前浏览器，最多保留最近 30 次；录音仅在当前页面内可回放，刷新后不保留。</p>
          {records.length ? <div className="history-list">{records.map((record) => <article className="history-card" key={record.id}><div className="history-icon"><MessageCircle size={21} /></div><div className="history-info"><h2>{record.role || '面试表达练习'}</h2><p>{record.background}</p><small>{formatDate(record.createdAt)}<span>·</span>{record.mode === 'demo' ? '预设演示' : 'API 练习'}<span>·</span>{record.messages.filter((m) => m.role === 'user').length} 次回答</small></div><div className="history-actions"><button className="icon-button" title="导出记录" aria-label="导出记录" onClick={() => downloadRecord(record)}><ArrowDownToLine size={18} /></button><button className="secondary" disabled={busy} onClick={() => { setSession(record.id === session?.id ? session : record); setPage('practice'); setAnswer(''); setAudioUrl(''); setSpeech(null); audioBlob.current = null; setError(''); }}>继续查看<ArrowRight size={15} /></button></div></article>)}</div> : <div className="empty-state"><History size={32} /><h2>第一段练习，等你开始。</h2><p>完成一次回答后，这里就会出现记录。</p><button className="primary" onClick={newSession}>去练习<ArrowRight size={16} /></button></div>}
        </> : <>
          <div className="page-heading"><div><span className="eyebrow">SPEAK WITH CLARITY</span><h1>{session ? '把想法，说得更清楚。' : '从你的经历，开始练习。'}</h1><p>{session ? '围绕一个问题，回答、补充，再试一次。' : '从面试场景开始，一次只练一个表达问题。'}</p></div>{session && <button className="export-button" onClick={() => downloadRecord(session)}><ArrowDownToLine size={16} />导出本轮</button>}</div>
          <div className="stepper" role="group" aria-label="练习进度">{steps.map((label, index) => <div key={label} className={`step ${step === index ? 'current' : ''} ${step > index ? 'passed' : ''}`}><span>{step > index ? <Check size={13} /> : `0${index + 1}`}</span>{label}{index < 2 && <i />}</div>)}</div>

          {!session ? <div className="setup-grid"><section className="card setup-card"><div className="section-title"><span className="tile-icon"><FileText size={19} /></span><div><h2>先认识一下你</h2><p>告诉陪练你想讲什么，问题才有依据。</p></div></div>
            <label className="field-label" htmlFor="role">这次练习的目标岗位<span>选填</span></label><input id="role" value={role} onChange={(event) => setRole(event.target.value)} maxLength={200} placeholder="例如：产品经理实习" />
            <div className="label-row"><label className="field-label" htmlFor="background">你的经历或练习背景</label><button className="text-button" disabled={busy} onClick={() => { setBackground(DEMO_BACKGROUND); setMode('demo'); setError(''); }}>填入演示背景<ArrowRight size={13} /></button></div>
            <textarea id="background" className="background-input" value={background} onChange={(event) => setBackground(event.target.value)} maxLength={20000} placeholder={'可以粘贴一段简历，或简单介绍：\n\n你参与过什么项目？\n你负责什么、做过哪些具体事情？\n你这次最想练习讲清楚什么？'} />
            <div className="input-meta"><span>先提供一段经历即可</span><span>{background.length.toLocaleString()} / 20,000</span></div>
            <div className="attachment-note"><FileText size={15} /><span>图片、PDF 和背景语音的解析稍后接入，当前先用文字背景。</span></div>
            <div className="setup-footer"><span className="privacy-note"><Check size={14} />开始前可随时修改背景</span><button className="primary" onClick={start} disabled={!background.trim() || pending}>{pending ? <LoaderCircle className="spin" size={17} /> : null}{pending ? '正在出题' : '开始练习'}<ArrowRight size={17} /></button></div>
          </section><aside className="setup-aside"><div className="goal-card"><div className="round-icon"><Target size={23} /></div><span className="eyebrow">TODAY’S FOCUS</span><h2>今天，<br />练清楚一个问题。</h2><p>不追求一次说得完整。先找到具体缺口，再练一次。</p><div className="goal-line" /><ol><li><span>1</span><div><strong>说一段真实经历</strong><small>让问题落到具体事情上</small></div></li><li><span>2</span><div><strong>找到一句具体原话</strong><small>知道哪里没让人听明白</small></div></li><li><span>3</span><div><strong>补充、重答、换题</strong><small>看看下一次能否独立说清</small></div></li></ol></div><div className="demo-note"><Lightbulb size={18} /><p>还没准备好材料？<br />点击「填入演示背景」，先体验一次流程。示例反馈不代表真实分析。</p></div></aside></div> : <div className="practice-grid">
            <section className="conversation-column">
              <div className="session-meta"><span className="session-dot" /><strong>{session.role || '面试表达练习'}</strong><span>{session.mode === 'demo' ? '预设流程演示' : 'API 陪练'}</span></div>
              <div className="conversation" aria-live="polite">{session.messages.map((message, index) => <article className={`message ${message.role}`} key={`${session.id}-${index}`}><div className={`avatar ${message.role === 'user' ? 'user-avatar' : ''}`}>{message.role === 'user' ? '我' : <AudioLines size={17} />}</div><div className="message-content"><div className="message-label">{message.role === 'user' ? '你的回答' : '开口陪练'}<span>{message.stage === 'initial' ? '开始练习' : stages[message.stage]}</span></div><div className="message-text">{message.text}</div>{(message.audioUrl || message.speech) && <SpeechPlayback audioUrl={message.audioUrl} speech={message.speech} edited={message.speech?.textEdited} />}{message.feedback && <div className="feedback-card"><span className="feedback-label"><Target size={14} />{session.mode === 'demo' ? '示例反馈' : '本轮反馈'}</span><blockquote>“{message.feedback.quote}”</blockquote><p>{message.feedback.problem}</p><div className="feedback-action"><span>试着这样改</span><p>{message.feedback.action}</p></div><div className="check-line"><Check size={14} /><span>下轮检查：{message.feedback.check}</span></div></div>}</div></article>)}<div ref={bottom} /></div>
              {!done && <div className="composer card"><div className="composer-heading"><span className="stage-pill">{stages[session.stage]}</span>{session.mode === 'demo' && <button className="text-button" disabled={busy || recording} onClick={() => { setAnswer(DEMO_ANSWERS[{ answer: 0, followup: 1, retry: 2, transfer: 3 }[session.stage]] || ''); setAudioUrl(''); setSpeech(null); audioBlob.current = null; setError(''); }}>填入示例<ArrowRight size={13} /></button>}</div><h2 className="current-question">{session.question}</h2><textarea aria-label="本轮回答" value={answer} onChange={(event) => setAnswer(event.target.value)} disabled={busy || recording} maxLength={12000} placeholder="开口录一段，转写后先核对文字，再提交给陪练；也可以直接输入回答。" />
                {audioUrl && <div className="recording-preview"><SpeechPlayback audioUrl={audioUrl} speech={speech} edited={Boolean(speech && answer !== speech.rawText)} label="待提交录音" />
                  <div className="transcription-status"><small role="status">{transcribing ? '正在转写，处理时间可能接近录音时长，请稍候…' : speech ? '转写完成，请先核对文字，再提交回答。' : '录音已保留；配置语音识别后可转写，也可手动填入文字。'}</small>
                  <button className="secondary" onClick={() => transcribe()} disabled={busy || recording}>{transcribing ? <LoaderCircle className="spin" size={14} /> : null}{transcribing ? '正在转写' : speech ? '重新转写' : '转写录音'}</button></div></div>}
                <div className="composer-bottom"><button className={`record-button ${recording ? 'recording' : ''}`} onClick={toggleRecord} disabled={busy}>{recording ? <Square size={16} fill="currentColor" /> : <Mic size={17} />}{recording ? `结束录音 ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : audioUrl ? '重新录音' : '开始录音'}</button><span className="record-limit">单次最多 3 分钟</span><button className="primary submit" onClick={submit} disabled={!answer.trim() || busy || recording}>{pending ? <LoaderCircle className="spin" size={16} /> : <Send size={16} />}{pending ? '处理中' : '提交回答'}</button></div><p className="composer-note">{session.mode === 'demo' ? '演示模式只对预设示例展示固定反馈；你的真实回答会记录，不会自动评分。' : '提交前请核对转写。陪练分析你提交的文字；时间戳用于回听，尚不据此判断卡顿或情绪。'}</p></div>}
              {done && <div className="completion-card"><div className="round-icon"><Check size={24} /></div><h2>一轮练习，完成了。</h2><p>{session.mode === 'demo' ? '你已体验完整流程。接入模型后，再用真实回答检查反馈质量。' : '本轮已记录。一次练习不代表能力提高，可以在新情境下继续检查。'}</p><div><button className="secondary" onClick={() => downloadRecord(session)}><ArrowDownToLine size={16} />导出记录</button><button className="primary" onClick={newSession}><RotateCcw size={16} />开始下一轮</button></div></div>}
            </section><aside className="training-aside"><div className="card focus-panel"><span className="eyebrow">THIS SESSION</span><h2><Target size={18} />本轮训练目标</h2><p>{session.target || '从真实回答中找到一个具体问题。'}</p><div className="focus-divider" /><h3>你的练习背景</h3><p className="background-summary">{session.background}</p></div><div className="small-note"><CircleHelp size={17} /><p>文字记录保存在此浏览器。录音仅在当前页面保留，刷新后不可回放。</p></div></aside>
          </div>}
        </>}
        {(error || storageError) && <div className="error-banner" role="alert"><CircleHelp size={17} /><span>{error || storageError}</span><button aria-label="关闭提示" onClick={() => { setError(''); setStorageError(''); }}><X size={16} /></button></div>}
        <footer className="page-footer">开口 · 表达陪练<span>先说出来，再练清楚。</span></footer>
      </main>
    </div>

    {settings && <div className="modal-backdrop" onClick={(event) => { if (event.target === event.currentTarget) setSettings(false); }}><section className="settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title"><button className="close-modal icon-button" aria-label="关闭模型设置" onClick={() => setSettings(false)}><X size={20} /></button><span className="tile-icon"><Settings2 size={21} /></span><h2 id="settings-title">模型设置</h2><p>{serverConfigured ? '本机服务已配置 DeepSeek，可直接开始文字陪练。' : '可以体验预设演示，或填写 API 配置分析真实回答。'}</p><div className="mode-tabs"><button className={mode === 'demo' ? 'selected' : ''} onClick={() => setMode('demo')}>流程演示</button><button className={mode === 'api' ? 'selected' : ''} onClick={() => setMode('api')}>API 模式</button></div>{mode === 'api' ? <><label className="field-label" htmlFor="base-url">API 基础地址</label><input id="base-url" type="url" placeholder="https://服务商地址/v1" value={provider.baseUrl} onChange={(e) => setProvider({ ...provider, baseUrl: e.target.value })} /><label className="field-label" htmlFor="model">模型名称</label><input id="model" placeholder="填写服务商的模型标识" value={provider.model} onChange={(e) => setProvider({ ...provider, model: e.target.value })} /><label className="field-label" htmlFor="api-key">API 密钥</label><input id="api-key" type="password" autoComplete="off" placeholder={serverConfigured ? '本机服务已配置，留空即可' : '仅本次页面内使用，不写入记录'} value={provider.apiKey} onChange={(e) => setProvider({ ...provider, apiKey: e.target.value })} /><p className="settings-hint">{serverConfigured ? '密钥由本机服务在内存中保管，页面无需填写；重启服务后需重新配置。切换其他 API 地址时请单独填写密钥。' : '基础地址后会添加 /chat/completions。页面填写的密钥不持久保存；刷新后需重新填写。'}</p></> : <div className="demo-settings-info"><Lightbulb size={21} /><p>不需要密钥。使用示例背景和回答，体验出题、反馈、追问、重答和换题；示例内容不代表模型能力。</p></div>}<div className="asr-settings"><h3>语音识别</h3><p className="settings-hint">阿里云百炼 · 北京地域。录音转写后先由你核对，再交给陪练分析。</p>
      <label className="field-label" htmlFor="asr-key">百炼 API Key</label><input id="asr-key" type="password" autoComplete="off" value={asrApiKey} placeholder={asrServerConfigured ? '本机服务已配置，留空即可' : '仅当前页面使用，刷新后需重新填写'} onChange={(event) => setAsrApiKey(event.target.value)} />
      <p className="settings-hint">{asrServerConfigured ? '服务端密钥不返回页面。' : '尚未创建密钥也能先体验演示或手动输入回答。'}页面填写的密钥不写入训练记录；转写时录音会发送到阿里云。使用前请在控制台核对可用额度。</p></div>
      <div className="settings-status"><span />{asrServerConfigured || asrApiKey.trim() ? '语音识别已配置，实际识别效果待录音验证' : '语音识别代码已接入，等待 API Key'}；声音诊断和图片 / PDF 解析待接入</div>{session && <p className="settings-hint">当前练习保持原模式，模式切换从下一次新练习生效。</p>}<button className="primary full-width" onClick={() => setSettings(false)}>完成<Check size={16} /></button></section></div>}
  </div>;
}

createRoot(document.getElementById('root')).render(<App />);
