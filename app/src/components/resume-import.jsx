import React, { useEffect, useRef, useState } from 'react';
import { Check, FileText, LoaderCircle, Upload, X } from 'lucide-react';
import { Button } from './ui/button';
import { Textarea } from './ui/textarea';
import { MAX_RESUME_CHARS, RESUME_ACCEPT, validateResumeFile } from '../../shared-resume.js';

function fileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(new Error('无法读取所选文件，请重新选择。'));
    reader.readAsDataURL(file);
  });
}

export function ResumeImport({ background, disabled, reading, setReading, setReviewPending, onApply, idPrefix = '' }) {
  const input = useRef(null);
  const controller = useRef(null);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const [applied, setApplied] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  useEffect(() => () => { controller.current?.abort(); setReading(false); setReviewPending(false); }, [setReading, setReviewPending]);
  const fileInputId = `${idPrefix}resume-file`;
  const previewTitleId = `${idPrefix}resume-preview-title`;
  const reviewHelpId = `${idPrefix}resume-review-help`;
  const resumeTextId = `${idPrefix}resume-text`;
  const resumeConfirmId = `${idPrefix}resume-confirm`;

  async function upload(file) {
    if (!file || reading || disabled) return;
    setError('');
    try { validateResumeFile(file); } catch (err) { setError(err.message); return; }
    const abort = new AbortController(); controller.current = abort;
    setReading(true);
    const timer = setTimeout(() => abort.abort('timeout'), 125000);
    try {
      const data = await fileAsBase64(file);
      if (abort.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const response = await fetch('/api/resume', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: file.name, data }), signal: abort.signal });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '简历读取失败，请重试。');
      setPreview({ ...result, name: file.name }); setReviewPending(true); setConfirmed(false); setApplied('');
    } catch (err) {
      setError(err.name === 'AbortError' ? abort.signal.reason === 'timeout'
        ? '读取超过 2 分钟，请换用文字版 PDF 或粘贴文字。原背景仍保留。'
        : '已取消读取，原背景仍保留。' : err.message);
    } finally { clearTimeout(timer); controller.current = null; setReading(false); }
  }
  function apply(append) {
    if (!preview || !confirmed) return;
    const text = append ? `${background.trim()}\n\n${preview.text.trim()}` : preview.text.trim();
    if (text.length > MAX_RESUME_CHARS) { setError('合并后超过 20,000 字符，请先删减背景或识别文字。'); return; }
    onApply(text); setReviewPending(false); setApplied(preview.name); setPreview(null); setError('');
  }

  return <div className="resume-import">
    <input id={fileInputId} ref={input} type="file" accept={RESUME_ACCEPT} className="sr-only" aria-label="上传简历文件" disabled={disabled || reading}
      onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void upload(file); }} />
    <div className="resume-upload-row"><Button type="button" variant="outline" className="resume-upload-button" disabled={disabled || reading} onClick={() => input.current?.click()}>
      {reading ? <LoaderCircle size={16} className="spin" /> : <Upload size={16} />}{reading ? '正在读取简历' : '上传简历'}
    </Button>{reading && <Button type="button" variant="ghost" size="sm" onClick={() => controller.current?.abort()}>取消</Button>}<p>PDF / DOC / DOCX / JPG / PNG · 最多 10 MB，PDF 最多 6 页</p></div>
    <p className="resume-privacy">文件在本机读取，不保存原文件；确认后，背景文字会在出题时发送给所选模型。</p>
    {error && <p className="resume-error" role="alert">{error}</p>}
    {applied && <p className="resume-applied" role="status"><Check size={14} />已使用「{applied}」的文字，请在下方背景中继续补充或修改。</p>}
    {preview && <section className="resume-preview" aria-labelledby={previewTitleId}>
      <div className="resume-preview-heading"><div><FileText size={16} /><h3 id={previewTitleId}>核对简历文字</h3></div><Button type="button" variant="ghost" size="icon" aria-label="放弃本次识别" disabled={reading} onClick={() => { setPreview(null); setReviewPending(false); setError(''); }}><X size={16} /></Button></div>
      <p className="resume-file-name">{preview.name}{preview.pages ? ` · ${preview.pages} 页` : ''}{preview.ocrPages ? ' · 含图片识别' : ''}</p>
      <p id={reviewHelpId}>请核对职责、项目、时间和数字，删除不想交给模型的信息。这里只提取文字，不补写经历。</p>
      {preview.warnings.length > 0 && <ul className="resume-warnings">{preview.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
      <label htmlFor={resumeTextId} className="sr-only">识别出的简历文字</label><Textarea id={resumeTextId} value={preview.text} maxLength={MAX_RESUME_CHARS} aria-describedby={reviewHelpId} disabled={reading} onChange={(event) => { setPreview({ ...preview, text: event.target.value }); setConfirmed(false); }} />
      <label className="resume-confirm"><input id={resumeConfirmId} type="checkbox" checked={confirmed} disabled={reading} onChange={(event) => setConfirmed(event.target.checked)} />我已核对，将这些文字用于本轮出题</label>
      <div className="resume-preview-actions">{background.trim() && <Button type="button" variant="outline" disabled={!confirmed || !preview.text.trim() || reading} onClick={() => apply(true)}>追加到现有背景</Button>}<Button type="button" className="resume-apply" disabled={!confirmed || !preview.text.trim() || reading} onClick={() => apply(false)}>{background.trim() ? '替换现有背景' : '使用这份简历'}<Check size={15} /></Button></div>
    </section>}
  </div>;
}
