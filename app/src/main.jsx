import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PracticeView } from './components/practice-view';
import { DEMO_ANSWERS, DEMO_BACKGROUND } from '../shared-demo.js';
import { trainingHistory } from '../shared-context.js';
import { recordingToPcm } from './audio.js';
import { SpeechAnalysis } from './components/speech-analysis';
import { createLiveRecognition } from './live-asr.js';
import './app.css';

const STORAGE = 'expression-practice.records.v1';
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
    {speech && <SpeechAnalysis analysis={speech.analysis} error={speech.analysisError} jump={jump} playable={Boolean(audioUrl)} />}
    {playError && <p role="status" className="transcript-hint">{playError}</p>}
  </div>;
}

function App() {
  const [page, setPage] = useState('practice');
  const [background, setBackground] = useState('');
  const [resumeReading, setResumeReading] = useState(false);
  const [resumeReviewPending, setResumeReviewPending] = useState(false);
  const [role, setRole] = useState('产品经理实习');
  const [mode, setMode] = useState('demo');
  const [provider, setProvider] = useState({ baseUrl: '', model: '', apiKey: '' });
  const [serverConfigured, setServerConfigured] = useState(false);
  const [asrServerConfigured, setAsrServerConfigured] = useState(false);
  const [audioModelConfigured, setAudioModelConfigured] = useState(false);
  const [asrApiKey, setAsrApiKey] = useState('');
  const [transcribing, setTranscribing] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [recordingNotice, setRecordingNotice] = useState('');
  const [liveRecording, setLiveRecording] = useState(false);
  const [speech, setSpeechState] = useState(null);
  const speechRef = useRef(null);
  function setSpeech(value) {
    const next = typeof value === 'function' ? value(speechRef.current) : value;
    speechRef.current = next; setSpeechState(next);
  }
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
  const audioRequest = useRef(null);
  const analysisRequest = useRef(null);
  const recordingTask = useRef(null);
  const sessionRef = useRef(null);
  sessionRef.current = session;
  const busy = pending || transcribing || recordingStarting || resumeReading;

  useEffect(() => {
    let active = true;
    fetch('/api/health').then((res) => res.json()).then((health) => {
      if (!active) return;
      setAsrServerConfigured(Boolean(health.asrConfigured));
      setAudioModelConfigured(Boolean(health.audioModelConfigured));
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
  useEffect(() => () => { audioRequest.current?.abort(); analysisRequest.current?.controller.abort(); recordingTask.current?.live?.cancel(); stream.current?.getTracks().forEach((track) => track.stop()); urls.current.forEach(URL.revokeObjectURL); }, []);

  function save(next) {
    sessionRef.current = next;
    setSession(next);
    setRecords((all) => [serializable(next), ...all.filter((item) => item.id !== next.id)].slice(0, 30));
  }
  function newSession() {
    if (activeRequest.current || recording) return;
    setMode(serverConfigured || provider.apiKey.trim() ? 'api' : 'demo');
    setSession(null); setAnswer(''); setAudioUrl(''); setSpeech(null); audioBlob.current = null; setError(''); setPage('practice');
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
  function startFromReview({ question, target, passCriteria, basis, competency, background: reviewBackground, role: reviewRole }) {
    if (activeRequest.current || recording) return;
    const nextRole = (reviewRole || role || '面试表达练习').slice(0, 200);
    const baseText = (reviewBackground || background || '').trim();
    const safeBasis = (basis || question).trim().slice(0, 1000);
    let nextBackground = baseText.includes(safeBasis) ? baseText : [baseText, `原面试复盘依据：${safeBasis}`].filter(Boolean).join('\n\n');
    if (nextBackground.length > 20000) {
      const prefix = `原面试复盘依据：${safeBasis}\n\n`;
      nextBackground = prefix + baseText.slice(0, Math.max(0, 20000 - prefix.length));
    }
    const competencies = ['个人贡献', '问题定位', '优先级', '方案决策', '结果验证', '协作推进', 'AI产品判断', '复盘反思'];
    const questionCard = {
      basis: safeBasis,
      competency: competencies.includes(competency) ? competency : '方案决策',
      observe: target.slice(0, 600),
      passCriteria: passCriteria.slice(0, 600),
      followupWhen: '同一缺口最多两轮，补齐即止，不临时增加要求',
    };
    setMode('api'); setBackground(nextBackground); setRole(nextRole);
    save({
      id: crypto.randomUUID(), createdAt: new Date().toISOString(),
      background: nextBackground, role: nextRole, mode: 'api', stage: 'transfer',
      question, target, questionCard,
      messages: [{ role: 'assistant', text: `围绕复盘发现的主要问题开始同考点新题练习：${question}`, feedback: null, stage: 'initial', question, questionCard }],
    });
    setAnswer(''); setAudioUrl(''); setSpeech(null); audioBlob.current = null; setError(''); setPage('practice');
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
  function useRealPractice() {
    if (activeRequest.current || recording) return;
    setMode('api'); setError('');
    if (!serverConfigured && !provider.apiKey.trim()) { setSettings(true); return; }
    if (!session) return;
    if (session.stage === 'complete') {
      setBackground(session.background); setRole(session.role); setSession(null);
      setAnswer(''); setAudioUrl(''); setSpeech(null); audioBlob.current = null;
      return;
    }
    // Fork the question, keeping the demo record intact and excluding its fixed feedback.
    const lastUser = session.messages.at(-2);
    const lastReply = session.messages.at(-1);
    const reusableAnswer = lastUser?.role === 'user' && lastUser.stage === session.stage
      && lastReply?.role === 'assistant' && !lastReply.feedback ? lastUser : null;
    if (!answer.trim() && !audioUrl && reusableAnswer) {
      setAnswer(reusableAnswer.text); setSpeech(reusableAnswer.speech || null);
      setAudioUrl(reusableAnswer.audioUrl || ''); setSeconds(reusableAnswer.audioSeconds || 0);
      audioBlob.current = null;
    }
    save({ id: crypto.randomUUID(), createdAt: new Date().toISOString(),
      background: session.background, role: session.role, mode: 'api', stage: 'answer',
      question: session.question, target: '',
      messages: [{ role: 'assistant', text: session.question, feedback: null, stage: 'initial' }],
    });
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
    if (activeRequest.current || resumeReading || resumeReviewPending || !background.trim()) return;
    activeRequest.current = true; setPending(true); setError('');
    try {
      const result = await request({ mode, background, role, stage: 'initial' });
      save({ id: crypto.randomUUID(), createdAt: new Date().toISOString(), background, role, mode,
        stage: result.nextStage, question: result.question, target: result.target, questionCard: result.questionCard,
        messages: [{ role: 'assistant', text: result.message, feedback: result.feedback, stage: 'initial', question: result.question, questionCard: result.questionCard }],
      });
      setAnswer(''); setAudioUrl(''); setSpeech(null); audioBlob.current = null;
    } catch (err) { setError(err.name === 'TimeoutError' ? '请求超时，请重试。背景仍保留。' : err.message); }
    finally { activeRequest.current = false; setPending(false); }
  }
  async function submit() {
    if (!session || !answer.trim() || activeRequest.current || recording) return;
    activeRequest.current = true; setPending(true); setError('');
    const text = answer.trim();
    const submittedSpeech = speechRef.current;
    const pendingSound = analyzing && submittedSpeech?.recordingId === recordingTask.current?.id;
    try {
      const result = await request({ mode: session.mode, background: session.background, role: session.role,
        stage: session.stage, answer: text, history: trainingHistory(session.messages),
        question: session.question, target: session.target, questionCard: session.questionCard || null,
        ...(submittedSpeech ? { speech: { rawText: submittedSpeech.rawText, textEdited: text !== submittedSpeech.rawText,
          model: submittedSpeech.model, durationMs: submittedSpeech.durationMs, words: submittedSpeech.words,
          ...(submittedSpeech.analysis ? { analysis: submittedSpeech.analysis } : {}),
          ...(pendingSound ? { analysisError: '声音分析尚未完成，只能使用提交时已有依据。' } : submittedSpeech.analysisError ? { analysisError: submittedSpeech.analysisError } : {}) } } : {}),
      });
      const latestSpeech = speechRef.current?.recordingId === submittedSpeech?.recordingId ? speechRef.current : submittedSpeech;
      save({ ...session, stage: result.nextStage, question: result.question, target: result.target, questionCard: result.questionCard,
        messages: [...session.messages, { role: 'user', text, audioUrl, stage: session.stage, audioSeconds: audioUrl ? seconds : 0,
          ...(latestSpeech ? { speech: { ...latestSpeech, textEdited: text !== latestSpeech.rawText } } : {}) }, { role: 'assistant', text: result.message, feedback: result.feedback, speechFeedback: result.speechFeedback, analysisPendingAtSubmit: pendingSound, stage: session.stage, question: result.question, questionCard: result.questionCard }],
      });
      setAnswer(''); setAudioUrl(''); setSpeech(null); audioBlob.current = null; setSeconds(0);
    } catch (err) { setError(err.name === 'TimeoutError' ? '请求超时，回答仍保留。可以重试。' : err.message); }
    finally { activeRequest.current = false; setPending(false); }
  }
  function patchSound(task, analysis, analysisError) {
    function patch(speech) {
      if (!speech || speech.recordingId !== task.id) return speech;
      const next = { ...speech, ...(analysis ? { analysis } : {}) };
      if (analysisError) {
        next.analysisError = analysisError;
        if (next.analysis) next.analysis = { ...next.analysis, status: 'partial', components: Object.fromEntries(
          Object.entries(next.analysis.components).map(([key, c]) => [key, c.status === 'pending' ? { ...c, status: 'failed', message: analysisError } : c])) };
      } else delete next.analysisError;
      return next;
    }
    if (speechRef.current?.recordingId === task.id) setSpeech(patch(speechRef.current));
    const patchRecord = (record) => !record || record.id !== task.owner ? record : {
      ...record, messages: record.messages.map((message) => message.speech?.recordingId === task.id ? { ...message, speech: patch(message.speech) } : message),
    };
    setSession((current) => { const next = patchRecord(current); sessionRef.current = next; return next; });
    setRecords((current) => current.map(patchRecord));
  }
  async function analyzeSound(pcm, transcript, task) {
    analysisRequest.current?.controller.abort();
    const controller = new AbortController();
    analysisRequest.current = { id: task.id, controller }; setAnalyzing(true);
    try {
      const response = await fetch('/api/speech-analysis', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audio: pcm.audio, sampleRate: pcm.sampleRate,
          transcript: { rawText: transcript.rawText, words: transcript.words },
          ...(asrApiKey.trim() ? { apiKey: asrApiKey.trim() } : {}) }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(105000)]),
      });
      if (!response.ok) { const error = await response.json(); throw new Error(error.error || '声音分析失败，转写仍可使用。'); }
      const reader = response.body.getReader(), decoder = new TextDecoder();
      let buffer = '', complete = false;
      for (;;) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        if (buffer.length > 1024 * 1024) throw new Error('声音分析返回过长，转写仍可使用。');
        const lines = buffer.split('\n'); buffer = lines.pop();
        for (const line of lines.filter(Boolean)) {
          const event = JSON.parse(line);
          if (event.analysis) patchSound(task, event.analysis);
          if (event.type === 'complete') complete = true;
          if (event.type === 'error') throw new Error(event.error);
        }
        if (done) break;
      }
      if (!complete) throw new Error('声音分析连接中断，转写和已完成的统计仍可使用。');
    } catch (error) {
      patchSound(task, null, controller.signal.aborted ? '本段声音分析已取消，转写和已完成依据仍保留。' : error.name === 'TimeoutError' ? '声音分析超时，转写和已完成依据仍保留。' : error.message);
    } finally {
      if (analysisRequest.current?.id === task.id) { analysisRequest.current = null; setAnalyzing(false); }
    }
  }
  function acceptTranscript(result, pcm, task) {
    const playbackUrl = URL.createObjectURL(pcm.playbackBlob);
    urls.current.push(playbackUrl); setAudioUrl(playbackUrl);
    setSpeech({ ...result, recordingId: task.id }); setAnswer(result.rawText);
    setSeconds(Math.round(pcm.durationMs / 1000)); task.pcm = pcm;
    void analyzeSound(pcm, result, task);
  }
  async function transcribe(blob = audioBlob.current, existingTask = recordingTask.current) {
    if (!blob || activeRequest.current) return;
    if (!asrApiKey.trim() && !asrServerConfigured) {
      setError('请先在模型设置中填写百炼 API Key。录音仍保留，也可以先手动填写回答。'); setSettings(true); return;
    }
    activeRequest.current = true; setTranscribing(true); setError('');
    const cancellation = new AbortController(); audioRequest.current = cancellation;
    const task = { id: crypto.randomUUID(), owner: sessionRef.current?.id, pcm: existingTask?.pcm || null };
    recordingTask.current = task;
    try {
      const pcm = task.pcm || await recordingToPcm(blob);
      task.pcm = pcm;
      const response = await fetch('/api/asr', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audio: pcm.audio, sampleRate: pcm.sampleRate, transcriptOnly: true, ...(asrApiKey.trim() ? { apiKey: asrApiKey.trim() } : {}) }),
        signal: AbortSignal.any([cancellation.signal, AbortSignal.timeout(pcm.durationMs + 60000)]),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '转写失败，录音仍保留，可以重试。');
      acceptTranscript(result, pcm, task);
    } catch (error) {
      setError(error.name === 'AbortError' ? '本次转写已取消，录音仍保留。' : error.name === 'TimeoutError' ? '转写超时，录音仍保留。' : error.message);
    } finally { audioRequest.current = null; activeRequest.current = false; setTranscribing(false); }
  }
  async function toggleRecord() {
    if (recording) { recorder.current?.stop(); return; }
    if (activeRequest.current) return;
    setError(''); setRecordingNotice('');
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { setError('当前浏览器无法录音，请使用支持录音的浏览器，或先输入回答。'); return; }
    activeRequest.current = true; setRecordingStarting(true);
    const task = { id: crypto.randomUUID(), owner: sessionRef.current?.id, live: null, pcm: null };
    try {
      analysisRequest.current?.controller.abort();
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (asrApiKey.trim() || asrServerConfigured) {
        try { task.live = await createLiveRecognition({ stream: stream.current, apiKey: asrApiKey, onPartial: (text) => setAnswer(text) }); }
        catch { setRecordingNotice('实时转写暂不可用，本次录音结束后再转写。'); }
      }
      recordingTask.current = task; setLiveRecording(Boolean(task.live));
      const chunks = []; const instance = new MediaRecorder(stream.current); let failed = false;
      recorder.current = instance;
      instance.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      instance.onerror = () => { failed = true; task.live?.cancel(); setError('录音中断，请重新录制。'); stream.current?.getTracks().forEach((track) => track.stop()); setRecording(false); };
      instance.onstop = async () => {
        setRecording(false);
        if (failed || !chunks.length) { task.live?.cancel(); stream.current?.getTracks().forEach((track) => track.stop()); if (!failed) setError('没有录到声音，请重试。'); return; }
        const blob = new Blob(chunks, { type: instance.mimeType || 'audio/webm' }); audioBlob.current = blob;
        const url = URL.createObjectURL(blob); urls.current.push(url); setAudioUrl(url);
        if (!task.live) { stream.current?.getTracks().forEach((track) => track.stop()); if (asrApiKey.trim() || asrServerConfigured) void transcribe(blob, task); return; }
        activeRequest.current = true; setTranscribing(true);
        audioRequest.current = { abort: () => task.live.cancel() };
        try {
          const live = await task.live.finish(); task.pcm = live.pcm;
          if (live.pcm) {
            audioBlob.current = live.pcm.playbackBlob;
            const wav = URL.createObjectURL(live.pcm.playbackBlob); urls.current.push(wav); setAudioUrl(wav);
          }
          if (live.error || !live.result || !live.pcm) throw new Error(live.error || '实时转写未返回完整录音，可以重试转写。');
          acceptTranscript(live.result, live.pcm, task);
        } catch (error) { setError(error.message); }
        finally { stream.current?.getTracks().forEach((track) => track.stop()); audioRequest.current = null; activeRequest.current = false; setTranscribing(false); setLiveRecording(false); }
      };
      secondsRef.current = 0; setSeconds(0); setAudioUrl(''); setSpeech(null); setAnswer(''); audioBlob.current = null;
      instance.start(250); task.live?.start(); setRecording(true);
    } catch {
      task.live?.cancel(); stream.current?.getTracks().forEach((track) => track.stop()); setError('未能使用麦克风，请允许录音或先输入回答。');
    } finally { activeRequest.current = false; setRecordingStarting(false); }
  }
  const step = !session ? 0 : ['retry', 'transfer', 'complete'].includes(session.stage) ? 2 : 1;
  const actualMode = session?.mode || mode;
  const done = session?.stage === 'complete';

  return <PracticeView app={{
    page, setPage, background, setBackground, role, setRole, mode, setMode, provider, setProvider,
    resumeReading, setResumeReading, resumeReviewPending, setResumeReviewPending,
    applyResume: (text) => { setBackground(text); setMode('api'); setError(''); },
    serverConfigured, asrServerConfigured, audioModelConfigured, asrApiKey, setAsrApiKey, transcribing, analyzing, liveRecording, recordingNotice, speech, settings, setSettings,
    cancelAudio: () => audioRequest.current?.abort(), cancelAnalysis: () => analysisRequest.current?.controller.abort(),
    session, setSession, records, answer, setAnswer, pending, error, storageError, setError, setStorageError,
    audioUrl, setAudioUrl, recording, recordingStarting, seconds, audioBlob, stream, bottom, busy, step,
    actualMode, done, newSession, useRealPractice, startFromReview, start, submit, transcribe, toggleRecord, setSpeech,
    fillDemoBackground: () => { setBackground(DEMO_BACKGROUND); setMode('demo'); setError(''); },
    fillDemoAnswer: () => { setAnswer(DEMO_ANSWERS[{ answer: 0, followup: 1, retry: 2, transfer: 3 }[session.stage]] || ''); setAudioUrl(''); setSpeech(null); audioBlob.current = null; setError(''); },
    downloadRecord, formatDate, SpeechPlayback,
  }} />;
}

createRoot(document.getElementById('root')).render(<App />);
