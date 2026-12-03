import React, { useRef, useState } from 'react';

const labels = { pace: '局部语速', pause: '停顿', filler: '口癖候选', repetition: '重复候选',
  volume: '录音电平', delivery: '语调与声音', emotion: '情绪听感候选', language: '语言候选' };
const sources = { asr_timing: '转写时间＋程序', asr_text: '原始转写＋规则', silero_vad: 'Silero VAD', pcm_rms: '音频采样计算', audio_model: '音频模型观察' };
const time = (ms) => `${(ms / 1000).toFixed(2)}秒`;

export function EvidenceList({ evidence, jump, playable }) {
  return <ul className="sound-evidence">{evidence.map((e) => <li key={e.id}>
    <div className="sound-evidence-label"><strong>{labels[e.category]}</strong><span>{e.kind === 'candidate' ? '待核对候选' : '测量值'}</span></div>
    <p>{e.text}</p>
    <div className="sound-evidence-meta"><span>{sources[e.source]}</span>{e.beginMs !== null
      ? <button type="button" disabled={!playable} onClick={() => jump(e.beginMs)} aria-label={`回听${time(e.beginMs)}至${time(e.endMs)}`}>{time(e.beginMs)}—{time(e.endMs)}{playable ? ' · 回听' : ' · 录音未保留'}</button>
      : <span>缺少可靠时间，未补造定位</span>}</div>
  </li>)}</ul>;
}

export function SpeechAnalysis({ analysis, error, jump, playable }) {
  if (!analysis) return error ? <p className="sound-status" role="status">{error}</p> : null;
  const components = [['vad', '停顿检测'], ['metrics', '局部统计'], ['audioModel', '音频理解']];
  return <details className="sound-analysis"><summary>声音分析 · {Object.values(analysis.components).some((c) => c.status === 'pending') ? '后台分析中' : analysis.status === 'ready' ? '已返回观察' : '部分完成'}</summary>
    <div className="sound-components">{components.map(([id, label]) => {
      const c = analysis.components[id];
      return <p key={id}><strong>{label}：{c.status === 'ok' ? '已完成' : c.status === 'pending' ? '进行中' : c.status === 'partial' ? '部分完成' : c.status === 'failed' ? '失败' : '未启用'}</strong><span>{c.message}</span></p>;
    })}</div>
    <p className="sound-status">{analysis.language.note} 下方展示依据，是否需要改由陪练结合回答判断。</p>
    {analysis.speechRanges?.length > 0 && <details className="sound-category"><summary>检测到的说话区间 · {analysis.speechRanges.length}段</summary><div className="sound-evidence-meta">{analysis.speechRanges.map((range) => <button key={range.beginMs} type="button" disabled={!playable} onClick={() => jump(range.beginMs)}>{time(range.beginMs)}—{time(range.endMs)}</button>)}</div></details>}
    {Object.entries(labels).map(([category, label]) => {
      const items = analysis.evidence.filter((e) => e.category === category);
      return items.length > 0 && <details className="sound-category" key={category}><summary>{label} · {items.length}条</summary><EvidenceList evidence={items} jump={jump} playable={playable} /></details>;
    })}
    {!analysis.evidence.length && <p className="sound-status">本轮没有可用依据，未生成声音结论。</p>}
    <ul className="sound-notes">{analysis.notes.map((note) => <li key={note}>{note}</li>)}</ul>
  </details>;
}

export function SoundFeedback({ feedback, audioUrl }) {
  const player = useRef(null);
  const [error, setError] = useState('');
  function jump(ms) {
    if (!player.current) return;
    player.current.currentTime = ms / 1000;
    player.current.play().catch(() => setError('请先点击播放器播放，再定位回听。'));
  }
  return <div className="feedback-panel sound-feedback" role="group" aria-label="本轮声音反馈">
    <strong>声音反馈 · 先回听核对</strong><p>{feedback.observation}</p>
    {audioUrl && <audio ref={player} controls src={audioUrl} aria-label="声音反馈对应的原录音" />}
    <EvidenceList evidence={feedback.evidence || []} jump={jump} playable={Boolean(audioUrl)} />
    <div className="action-callout"><span>下一次这样练</span><p>{feedback.action}</p></div>
    <p className="check-callout">{feedback.check}</p>
    {error && <p role="status">{error}</p>}
  </div>;
}
