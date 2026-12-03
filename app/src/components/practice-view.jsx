import React, { useState } from 'react';
import { ArrowDownToLine, ArrowRight, AudioLines, Check, ChevronRight, CircleHelp, FileText, History, LoaderCircle, Mic, Plus, RotateCcw, Send, Settings2, Sparkles, Square, Target, X } from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { Badge } from './ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { LiveWaveform } from './ui/live-waveform';
import { ResumeImport } from './resume-import';
import { SoundFeedback } from './speech-analysis';
import { ReviewView } from './review-view';

const phases = ['介绍经历', '回答与追问', '重答与换题'];
const stageNames = { answer: '初次回答', followup: '补充细节', retry: '重新回答', transfer: '换题练习', complete: '本轮结束' };
const legacyDemoMessage = '你的回答已记录。当前没有接入分析模型，因此不会判断这段回答的问题。可以点击「填入示例」继续体验完整流程，或在「模型设置」中接入 API。';

function displayMessage(message, demo) {
  if (demo && message.role === 'assistant' && message.text === legacyDemoMessage) {
    return '这段回答已记录在示例练习中，尚未交给模型分析。点击上方「用真实模型分析这题」，核对回答后提交；无需重复配置已连接的模型。';
  }
  return message.text;
}

function Feedback({ feedback, demo }) {
  return <div className="feedback-panel" role="group" aria-label="本轮反馈">
    <div className="feedback-heading"><span className="feedback-icon"><Target size={16} /></span><strong>{demo ? '示例反馈' : '这次，先练这一点'}</strong></div>
    <blockquote>{feedback.quote}</blockquote>
    <p>{feedback.problem}</p>
    <div className="action-callout"><span>下一次这样说</span><p>{feedback.action}</p></div>
    <div className="check-callout"><Check size={15} /><span>{feedback.check}</span></div>
  </div>;
}

export function PracticeView({ app }) {
  const [reviewBusy, setReviewBusy] = useState(false);
  const { page, setPage, background, setBackground, role, setRole, mode, setMode, provider, setProvider,
    resumeReading, setResumeReading, resumeReviewPending, setResumeReviewPending, applyResume,
    serverConfigured, asrServerConfigured, audioModelConfigured, cancelAudio, cancelAnalysis, asrApiKey, setAsrApiKey, transcribing, analyzing, liveRecording, recordingNotice, speech, settings, setSettings,
    session, setSession, records, answer, setAnswer, pending, error, storageError, setError, setStorageError,
    audioUrl, setAudioUrl, recording, recordingStarting, seconds, audioBlob, stream, bottom, busy, step,
    actualMode, done, newSession, useRealPractice, startFromReview, start, submit, transcribe, toggleRecord, fillDemoBackground, fillDemoAnswer,
    setSpeech, downloadRecord, formatDate, SpeechPlayback } = app;
  const answerCount = session?.messages.filter((message) => message.role === 'user').length || 0;
  const modelReady = serverConfigured || Boolean(provider.apiKey.trim());

  return <div className="app-shell">
    <header className="app-header">
      <a className="brand" href="/" aria-label="开口首页"><span className="brand-mark"><AudioLines size={22} strokeWidth={2.3} /></span><span>开口<span className="brand-caption">表达陪练</span></span></a>
      <nav className="header-nav" aria-label="主导航">
        <Button variant="ghost" className={`nav-tab ${page === 'practice' ? 'selected' : ''}`} onClick={() => setPage('practice')} disabled={recording || busy || reviewBusy}><Mic size={15} />练习</Button>
        <Button variant="ghost" className={`nav-tab ${page === 'review' ? 'selected' : ''}`} onClick={() => setPage('review')} disabled={recording || busy || reviewBusy}><AudioLines size={15} />录音复盘</Button>
        <Button variant="ghost" className={`nav-tab ${page === 'history' ? 'selected' : ''}`} onClick={() => setPage('history')} disabled={recording || busy || reviewBusy}><History size={15} />记录{records.length > 0 && <span className="record-count">{records.length}</span>}</Button>
      </nav>
      <div className="header-actions"><button className="connection-button" onClick={() => setSettings(true)}><span className={`status-dot ${actualMode === 'api' && modelReady ? 'connected' : ''}`} />{actualMode === 'demo' ? '演示模式' : modelReady ? '陪练已连接' : '待配置模型'}</button><Button variant="ghost" size="icon" className="settings-button" aria-label="模型设置" title="模型设置" onClick={() => setSettings(true)}><Settings2 size={18} /></Button></div>
    </header>

    <main className={session && page === 'practice' ? 'page practice-page' : 'page'}>
      <div hidden={page !== 'review'}><ReviewView provider={provider} asrApiKey={asrApiKey} serverConfigured={serverConfigured} asrServerConfigured={asrServerConfigured} onBusyChange={setReviewBusy} openSettings={() => setSettings(true)} practiceBackground={background} practiceRole={role} onStartPractice={startFromReview} /></div>
      {page === 'review' ? null : page === 'history' ? <div className="history-page">
        <div className="history-title"><div><span className="section-kicker">每一次练习，都有迹可循</span><h1>训练记录<span>{records.length}</span></h1></div><Button onClick={newSession} disabled={busy || recording}><Plus size={16} />新练习</Button></div>
        <p className="storage-note"><CircleHelp size={15} />记录保存在当前浏览器；录音仅在当前页面可回放，刷新后不保留。</p>
        {records.length ? <div className="history-list">{records.map((record) => <article className="history-card" key={record.id}>
          <span className="history-symbol"><AudioLines size={21} /></span><div className="history-info"><h2>{record.role || '面试表达练习'}</h2><p>{record.background}</p><div className="record-meta"><span>{formatDate(record.createdAt)}</span><span>{record.messages.filter((m) => m.role === 'user').length} 次回答</span><Badge variant="secondary">{record.mode === 'demo' ? '示例' : '真实练习'}</Badge></div></div>
          <div className="history-actions"><Button variant="ghost" size="icon" aria-label="导出记录" onClick={() => downloadRecord(record)}><ArrowDownToLine size={17} /></Button><Button variant="outline" disabled={busy} onClick={() => { setSession(record.id === session?.id ? session : record); setPage('practice'); setAnswer(''); setAudioUrl(''); setSpeech(null); audioBlob.current = null; setError(''); }}>查看<ArrowRight size={15} /></Button></div>
        </article>)}</div> : <section className="empty-state"><span className="empty-symbol"><History size={28} /></span><h2>还没有练习记录</h2><p>开始一轮练习，留下你的第一段回答。</p><Button onClick={newSession}>开始第一次练习<ArrowRight size={16} /></Button></section>}
      </div> : !session ? <div className="onboarding">
        <section className="welcome-heading"><span className="welcome-badge"><span />面试表达陪练</span><h1>把你的经历，<br /><span>说成自己的答案。</span></h1><p>从一段真实经历开始，找到表达中的一个问题，再练一次。</p></section>
        <section className="setup-panel" aria-labelledby="background-title">
          <div className="panel-heading"><div className="panel-title"><span className="document-symbol"><FileText size={19} /></span><div><h2 id="background-title">这次，你想练什么？</h2><p>上传简历或粘贴经历，核对后据此提问。</p></div></div><Badge variant="outline" className="scenario-badge">面试练习</Badge></div>
          <div className={`practice-mode-notice ${mode === 'demo' ? 'demo-notice' : ''}`}><div><strong>{mode === 'demo' ? '示例演示 · 固定回答' : '真实陪练'}</strong><p>{mode === 'demo' ? '仅体验预设流程，不分析你自己的回答。' : modelReady ? '提交回答后，由模型分析并追问。' : '开始前请先在模型设置中配置文字模型。'}</p></div>{mode === 'demo' && <Button variant="outline" size="sm" onClick={useRealPractice} disabled={busy}>切换真实陪练<ArrowRight size={14} /></Button>}</div>
          <div className="role-row"><label htmlFor="role">目标岗位<span>选填</span></label><Input id="role" value={role} onChange={(event) => setRole(event.target.value)} maxLength={200} placeholder="例如：产品经理实习" /></div>
          <ResumeImport background={background} disabled={pending} reading={resumeReading} setReading={setResumeReading} setReviewPending={setResumeReviewPending} onApply={applyResume} />
          <label htmlFor="background" className="sr-only">你的经历或练习背景</label><Textarea id="background" className="background-input" value={background} onChange={(event) => setBackground(event.target.value)} maxLength={20000} placeholder={'粘贴简历中的一段经历，或直接写下：\n\n我参与了什么项目？\n我负责什么，具体做过什么？\n这次最想把什么说清楚？'} />
          <div className="background-meta"><span>{resumeReviewPending ? '请先核对并使用上方简历，或放弃识别' : '背景可继续编辑，仅使用你确认的事实'}</span><span>{background.length.toLocaleString()} / 20,000</span></div>
          <div className="setup-actions"><Button variant="ghost" className="sample-button" onClick={fillDemoBackground} disabled={busy || resumeReviewPending}><Sparkles size={15} />查看固定示例</Button><Button size="lg" className="start-button" onClick={start} disabled={!background.trim() || busy || resumeReviewPending}>{pending ? <LoaderCircle className="spin" size={17} /> : null}{pending ? '正在准备第一道题' : mode === 'demo' ? '开始示例演示' : '开始真实陪练'}{!pending && <ArrowRight size={17} />}</Button></div>
        </section>
        <div className="journey-preview" aria-label="练习流程">{[{ icon: Mic, title: '说一段', text: '用语音回答一道题' }, { icon: Target, title: '找一点', text: '原话对应具体反馈' }, { icon: RotateCcw, title: '再试一次', text: '重答后换题检查' }].map(({ icon: Icon, title, text }, index) => <React.Fragment key={title}>{index > 0 && <ChevronRight className="journey-arrow" size={15} />}<div className="journey-item"><span><Icon size={17} /></span><div><strong>{title}</strong><p>{text}</p></div></div></React.Fragment>)}</div>
        <p className="setup-note">不必准备一整份简历，一段你熟悉的经历就够了。</p>
      </div> : <div className="practice-workspace">
        <div className="practice-heading"><div><span className="section-kicker">{session.role || '面试表达练习'}</span><h1>把这一题，说清楚。</h1></div><div className="session-actions"><Button variant="ghost" size="icon" aria-label="导出本轮" onClick={() => downloadRecord(session)}><ArrowDownToLine size={17} /></Button><Button variant="outline" size="sm" onClick={newSession} disabled={busy || recording}><Plus size={15} />新练习</Button></div></div>
        <div className="practice-progress" role="group" aria-label="练习进度">{phases.map((label, index) => <div key={label} className={`progress-step ${step === index ? 'current' : ''} ${step > index ? 'passed' : ''}`}><span>{step > index ? <Check size={12} /> : index + 1}</span>{label}{index < 2 && <i />}</div>)}</div>
        <div className={`practice-mode-notice ${session.mode === 'demo' ? 'demo-notice' : ''}`}><div><strong>{session.mode === 'demo' ? '本轮是示例演示' : '本轮是真实陪练'}</strong><p>{session.mode === 'demo' ? '录音可以转写，但不会判断真实回答的问题。切换后保留本题及待分析回答，旧示例仍在记录中。' : '提交核对后的回答，结合录音观察给反馈；你可以回听核对声音依据。'}</p></div>{session.mode === 'demo' && <Button className="real-practice-button" variant="outline" size="sm" onClick={useRealPractice} disabled={busy || recording}>{done ? '开始真实陪练' : '用真实模型分析这题'}<ArrowRight size={14} /></Button>}</div>
        <div className="session-context"><Target size={15} /><span>{session.target || '从真实回答中找到一个具体问题。'}</span><Badge variant="secondary">{session.mode === 'demo' ? '示例演示' : '真实陪练'}</Badge></div>
        <section className="conversation" aria-label="练习对话" aria-live="polite">{session.messages.filter((message) => message.stage !== 'initial').map((message, index) => <article className={`message ${message.role}`} key={`${session.id}-${index}`}><div className="message-label"><span className={`avatar ${message.role === 'user' ? 'user-avatar' : ''}`}>{message.role === 'user' ? '我' : <AudioLines size={15} />}</span><strong>{message.role === 'user' ? '你的回答' : '开口陪练'}</strong><span>{stageNames[message.stage]}</span></div><div className="message-text">{displayMessage(message, session.mode === 'demo')}</div>{(message.audioUrl || message.speech) && <SpeechPlayback audioUrl={message.audioUrl} speech={message.speech} edited={message.speech?.textEdited} />}{message.feedback && <Feedback feedback={message.feedback} demo={session.mode === 'demo'} />}{message.analysisPendingAtSubmit && <p className="transcript-hint">本轮陪练使用提交时已完成的依据；稍后返回的声音观察可在录音下查看。</p>}{message.speechFeedback && <SoundFeedback feedback={message.speechFeedback} audioUrl={session.messages.slice(0, session.messages.indexOf(message)).findLast((m) => m.role === 'user')?.audioUrl} />}</article>)}<div ref={bottom} /></section>
        {!done ? <section className="answer-panel" aria-label="本轮作答">
          <div className="question-heading"><Badge variant="secondary">{stageNames[session.stage]}</Badge><span>第 {answerCount + 1} 次回答</span>{session.mode === 'demo' && <Button variant="ghost" size="sm" onClick={fillDemoAnswer} disabled={busy || recording}>填入示例<ArrowRight size={13} /></Button>}</div>
          <h2 className="current-question">{session.question}</h2>
          {session.questionCard && <details className="transcript-details"><summary>本题依据与考点</summary>
            <p>简历依据：{session.questionCard.basis}</p><p>考察：{session.questionCard.competency} · {session.questionCard.observe}</p>
            <p>检查标准：{session.questionCard.passCriteria}</p><p>追问条件：{session.questionCard.followupWhen}</p>
          </details>}
          <div className={`voice-station ${recording ? 'is-recording' : ''}`}>
            <div className="waveform-wrap" aria-hidden="true"><LiveWaveform active={recording} mediaStream={stream.current} processing={transcribing} height={58} barWidth={3} barGap={5} barColor={recording ? '#dc4e62' : '#8a80cf'} mode="static" /></div>
            <Button className={`record-button ${recording ? 'recording' : ''}`} onClick={toggleRecord} disabled={busy} aria-label={recording ? '结束录音' : audioUrl ? '重新录音' : '开始录音'}>{recording ? <Square size={20} fill="currentColor" /> : recordingStarting ? <LoaderCircle className="spin" size={23} /> : <Mic size={23} />}</Button>
            <strong className="recording-label">{recording ? `正在录音 ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : recordingStarting ? '正在打开麦克风' : transcribing ? '正在等待转写定稿' : audioUrl ? '点击重新录音' : '点击麦克风，开始回答'}</strong><span className="recording-hint">{recording ? (liveRecording ? '边说边转写，说完后点击停止' : '说完后点击停止，结束后转写') : transcribing ? '文字定稿后即可核对，声音分析随后补回' : '单次最多 3 分钟，也可以直接输入文字'}</span>
          </div>
          {recordingNotice && <p className="transcript-hint" role="status">{recordingNotice}</p>}{analyzing && !recording && <div className="sound-processing" role="status"><LoaderCircle className="spin" size={14} /><span>声音分析进行中，可先核对文字、提交回答。</span><Button variant="ghost" size="sm" onClick={cancelAnalysis}>取消声音分析</Button></div>}<div className="answer-editor"><label htmlFor="answer">你的回答<span>{speech ? '转写已完成，请核对后提交' : '语音转写或手动输入'}</span></label><Textarea id="answer" aria-label="本轮回答" value={answer} onChange={(event) => setAnswer(event.target.value)} disabled={busy || recording} maxLength={12000} placeholder="回答会显示在这里。你可以先录音，也可以直接输入。" /></div>
          {audioUrl && <div className="recording-preview"><SpeechPlayback audioUrl={audioUrl} speech={speech} edited={Boolean(speech && answer !== speech.rawText)} label="待提交录音" /><div className="transcription-status"><span role="status">{transcribing ? '正在等待转写定稿…' : speech ? (analyzing ? '转写已完成，声音分析后台继续；可先核对并提交。' : '请核对识别结果，修改后再提交。') : '录音已保留，可以重新转写。'}</span><Button variant="outline" size="sm" onClick={() => transcribe()} disabled={busy || recording}>{transcribing && <LoaderCircle className="spin" size={13} />}{transcribing ? '处理中' : '重新转写与分析'}</Button>{transcribing && <Button variant="outline" size="sm" onClick={cancelAudio}>取消转写</Button>}</div></div>}
          <div className="answer-actions"><p><Check size={14} />{session.mode === 'demo' ? '示例模式仅演示流程' : '提交核对后的文字，获得本轮反馈'}</p><Button className="submit-button" onClick={submit} disabled={!answer.trim() || busy || recording}>{pending ? <LoaderCircle className="spin" size={16} /> : <Send size={16} />}{pending ? '正在分析' : '提交回答'}</Button></div>
        </section> : <section className="completion-panel"><span className="complete-symbol"><Check size={27} /></span><Badge variant="secondary">本轮结束</Badge><h2>这一轮，你已经说完了。</h2><p>{session.mode === 'demo' ? '示例流程已完成。准备好你的经历，再开始一次真实练习。' : '回看原话与重答，看看这一处问题发生了什么变化。一次练习不代表能力已经提高。'}</p><div><Button variant="outline" onClick={() => downloadRecord(session)}><ArrowDownToLine size={16} />导出记录</Button><Button onClick={newSession}><RotateCcw size={16} />开始下一轮</Button></div></section>}
        <details className="background-details"><summary><FileText size={14} />查看本轮背景</summary><p>{session.background}</p></details>
      </div>}
      <footer className="page-footer"><AudioLines size={14} /><span>开口 · 一次只练好一个表达问题</span><span className="footer-divider">/</span><span>记录保存在当前浏览器</span></footer>
    </main>

    {(error || storageError) && <div className="error-banner" role="alert"><CircleHelp size={18} /><span>{error || storageError}</span><Button variant="ghost" size="icon" aria-label="关闭提示" onClick={() => { setError(''); setStorageError(''); }}><X size={16} /></Button></div>}
    <Dialog open={settings} onOpenChange={setSettings}><DialogContent className="settings-dialog"><DialogHeader><span className="settings-symbol"><Settings2 size={20} /></span><DialogTitle>模型设置</DialogTitle><DialogDescription>设置文字陪练和录音分析，下一轮练习使用所选模式。</DialogDescription></DialogHeader>
      <div className="settings-connections"><div><span className={`status-dot ${modelReady ? 'connected' : ''}`} /><strong>文字陪练</strong><span>{serverConfigured ? 'DeepSeek 已配置' : provider.apiKey ? '已填写，待验证' : '尚未配置'}</span></div><div><span className={`status-dot ${asrServerConfigured ? 'connected' : ''}`} /><strong>转写与声音分析</strong><span>{asrServerConfigured ? (audioModelConfigured ? 'ASR / Omni 已配置' : 'ASR 已配置，音频理解未启用') : asrApiKey ? '已填写，待验证' : '尚未配置'}</span></div></div>
      <div className="mode-switch" aria-label="练习模式"><Button variant={mode === 'api' ? 'default' : 'ghost'} onClick={() => setMode('api')}>真实陪练</Button><Button variant={mode === 'demo' ? 'default' : 'ghost'} onClick={() => setMode('demo')}>示例演示</Button></div>
      {mode === 'demo' ? <p className="settings-note">使用固定示例体验流程，不会对你的真实回答生成分析。</p> : <details className="provider-details" open={!serverConfigured}><summary>文字模型配置{serverConfigured && <span>已配置，可直接练习</span>}</summary><div className="settings-fields"><label htmlFor="base-url">API 基础地址</label><Input id="base-url" value={provider.baseUrl} placeholder="https://api.deepseek.com" onChange={(e) => setProvider({ ...provider, baseUrl: e.target.value })} /><label htmlFor="model">模型名称</label><Input id="model" value={provider.model} placeholder="deepseek-flash" onChange={(e) => setProvider({ ...provider, model: e.target.value })} /><label htmlFor="api-key">API Key</label><Input id="api-key" type="password" autoComplete="off" value={provider.apiKey} placeholder={serverConfigured ? '服务端已配置，留空即可' : '输入 API Key'} onChange={(e) => setProvider({ ...provider, apiKey: e.target.value })} /></div></details>}
      <details className="provider-details" open={!asrServerConfigured}><summary>语音识别配置{asrServerConfigured && <span>已配置，无需填写</span>}</summary><div className="settings-fields"><label htmlFor="asr-key">百炼 API Key · 北京地域</label><Input id="asr-key" type="password" autoComplete="off" value={asrApiKey} placeholder={asrServerConfigured ? '服务端已配置，留空即可' : '输入百炼 API Key'} onChange={(e) => setAsrApiKey(e.target.value)} /><p>录音会发至阿里云，分别调用 Paraformer 转写和 Qwen-Omni 音频理解；Silero 停顿检测在本机运行。页面填写的 Key 仅在当前页面使用。</p></div></details>
      {session && <p className="settings-note">当前练习保持原模式，切换模式后请开始新练习。</p>}<Button className="settings-done" onClick={() => setSettings(false)}>完成<Check size={16} /></Button>
    </DialogContent></Dialog>
  </div>;
}
