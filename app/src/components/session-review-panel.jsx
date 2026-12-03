import React, { useState } from 'react';
import { ArrowDownToLine, CheckCircle2, ChevronDown, ChevronUp, LoaderCircle, Mic, RotateCcw, Target } from 'lucide-react';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { EvidenceList } from './speech-analysis';

const stamp = (ms) => `${Math.floor(ms / 60000)}:${(ms / 1000 % 60).toFixed(1).padStart(4, '0')}`;
const STATUS_LABELS = {
  clear: '初答已讲清',
  resolved_after_followup: '追问后已补齐',
  unresolved: '仍有缺口',
  insufficient: '信息不足',
};
const SPEAKER_LABELS = {
  candidate: '我',
  interviewer: '面试官',
  unknown: '待核对',
  ignore: '不分析',
};

function mapSoundEvidence(soundEvidence = []) {
  return soundEvidence
    .filter((item) => item?.evidence)
    .map((item) => ({
      ...item.evidence,
      id: `${item.rowId}-${item.evidenceId}`,
      beginMs: item.recordingBeginMs,
      endMs: item.recordingEndMs,
    }));
}

export function SessionReviewPanel({
  session,
  playable,
  busy,
  loadingGroupId,
  modelReady,
  jump,
  onExport,
  onExpandDetail,
  onRequestPractice,
  onStartVoicePractice,
  onFinishPractice,
}) {
  const [expanded, setExpanded] = useState({});
  const { overview, detailsByGroupId = {}, practice, rows = [] } = session;
  const rowMap = new Map(rows.map((row) => [row.id, row]));

  function toggleGroup(group) {
    const nextOpen = !expanded[group.id];
    setExpanded((prev) => ({ ...prev, [group.id]: nextOpen }));
    if (nextOpen && !detailsByGroupId[group.id]) {
      void onExpandDetail(group);
    }
  }

  function issueForPractice(practiceState) {
    return overview.priorities.find((item) => item.id === practiceState.issueId) || overview.priorities[0];
  }

  function launchVoicePractice() {
    if (!practice) return;
    const issue = issueForPractice(practice);
    const primaryGroup = overview.groups.find((group) => issue?.groupIds?.includes(group.id));
    const basisQuote = issue?.evidence?.[0]?.quote || practice.question;
    onStartVoicePractice({
      question: practice.question,
      target: practice.target,
      passCriteria: practice.passCriteria,
      basis: basisQuote,
      competency: primaryGroup?.competency || '',
      background: session.resume || '',
      role: session.role || '',
    });
  }

  return (
    <section className="review-card review-result" aria-labelledby="session-review-title">
      <div className="review-result-heading">
        <div>
          <span className="section-kicker">整场问答复盘 · {session.role || '未填岗位'}</span>
          <h2 id="session-review-title">整场重点与逐题报告</h2>
        </div>
        <Button variant="outline" onClick={onExport}>
          <ArrowDownToLine size={15} />导出整场复盘
        </Button>
      </div>
      <p className="transcript-hint">
        {session.fileName} · {stamp(session.durationMs)}
        {playable ? ' · 可点击时间定位回听原录音' : ' · 音频未保留，当前仅展示文字与时间位置'}
      </p>

      <div className="session-overview-box">
        <strong>整场概览</strong>
        <p>{overview.summary}</p>
      </div>

      {overview.uncertainties?.length > 0 && (
        <div className="review-warning">
          <strong>待核对边界</strong>
          <ul className="session-uncertainty-list">
            {overview.uncertainties.map((item) => <li key={item}>{item}</li>)}
          </ul>
        </div>
      )}

      <div id="session-priorities" className="session-section">
        <h3>优先改进问题（最多 3 项）</h3>
        {!overview.priorities.length ? (
          <p className="transcript-hint">
            本次未发现有明确原话或声音依据的未解决问题；可以在下方按题展开查看初答与追问过程。
          </p>
        ) : (
          <div className="session-priority-list">
            {overview.priorities.map((issue, index) => (
              <article className={`session-priority-card ${index === 0 ? 'is-primary' : ''}`} key={issue.id}>
                <div className="session-card-head">
                  <div className="session-badges">
                    <Badge variant={index === 0 ? 'default' : 'secondary'}>
                      {index === 0 ? '主要问题' : `优先 #${index + 1}`}
                    </Badge>
                    <Badge variant="outline">{issue.category === 'speech' ? '声音表现' : '内容与逻辑'}</Badge>
                  </div>
                  <Button
                    size="sm"
                    variant={index === 0 ? 'default' : 'outline'}
                    disabled={busy}
                    onClick={() => void onRequestPractice(issue, false)}
                  >
                    <Target size={14} />{index === 0 ? '练主要问题' : '改练此问题'}
                  </Button>
                </div>
                <p className="session-problem"><strong>问题：</strong>{issue.problem}</p>
                <p className="session-meta-line"><strong>为什么优先：</strong>{issue.whyPriority}</p>
                <p className="session-meta-line"><strong>训练目标：</strong>{issue.target}</p>
                <p className="session-meta-line"><strong>检查标准：</strong>{issue.passCriteria}</p>

                <div className="session-evidence-block">
                  <strong>本人原话依据</strong>
                  {issue.evidence.map((ev, evIndex) => (
                    <div className="session-quote-row" key={`${ev.rowId}-${evIndex}`}>
                      <blockquote>{ev.quote}</blockquote>
                      <button
                        type="button"
                        className="review-time"
                        disabled={!playable}
                        onClick={() => jump(ev.beginMs)}
                      >
                        {stamp(ev.beginMs)}—{stamp(ev.endMs)}{playable ? ' · 回听' : ' · 音频未保留'}
                      </button>
                    </div>
                  ))}
                </div>

                {issue.soundEvidence?.length > 0 && (
                  <div className="session-evidence-block">
                    <strong>声音依据</strong>
                    <EvidenceList evidence={mapSoundEvidence(issue.soundEvidence)} jump={jump} playable={playable} />
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </div>

      {practice && (
        <div className="session-practice-card" role="region" aria-label="同考点新题练习">
          <div className="session-card-head">
            <div>
              <span className="section-kicker">针对性训练 · 围绕选中问题</span>
              <h3>{practice.question}</h3>
            </div>
            <Button variant="ghost" size="sm" onClick={onFinishPractice} disabled={busy}>
              结束复盘
            </Button>
          </div>
          <p className="session-meta-line"><strong>训练目标：</strong>{practice.target}</p>
          <p className="session-meta-line"><strong>达标标准：</strong>{practice.passCriteria}</p>

          {practice.referenceAnswer && (
            <details open className="transcript-details">
              <summary>原题参考表达（仅组织已确认事实，请核对）</summary>
              <p className="review-reference">{practice.referenceAnswer}</p>
            </details>
          )}

          <div className="session-practice-actions">
            <Button
              onClick={launchVoicePractice}
              disabled={busy || !modelReady}
            >
              <Mic size={15} />用语音回答这道新题（进入陪练）
            </Button>
            {practice.referenceAnswer === null && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void onRequestPractice(issueForPractice(practice), true)}
              >
                查看原题参考表达
              </Button>
            )}
            {overview.priorities.length > 1 && (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => document.getElementById('session-priorities')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
              >
                <RotateCcw size={14} />换其他问题
              </Button>
            )}
          </div>
          {!modelReady && <p className="transcript-hint">请先在右上角「模型设置」连接文字模型后再开始语音陪练。</p>}
        </div>
      )}

      <div className="session-section">
        <h3>逐题问答目录 · {overview.groups.length} 题</h3>
        <div className="session-group-list">
          {overview.groups.map((group) => {
            const detail = detailsByGroupId[group.id];
            const isOpen = Boolean(expanded[group.id]);
            const groupRows = group.rowIds.map((id) => rowMap.get(id)).filter(Boolean);
            return (
              <article className="session-group-card" key={group.id}>
                <div className="session-card-head">
                  <div>
                    <div className="session-badges">
                      <strong>{group.title}</strong>
                      <Badge variant="secondary">{group.competency}</Badge>
                      <Badge variant={group.status === 'unresolved' ? 'outline' : 'secondary'}>
                        {STATUS_LABELS[group.status] || group.status}
                      </Badge>
                    </div>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => toggleGroup(group)}
                  >
                    {loadingGroupId === group.id ? <LoaderCircle size={14} className="spin" /> : isOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    {isOpen ? '收起详情' : detail ? '展开详情' : '分析本题详情'}
                  </Button>
                </div>

                <div className="session-group-turns">
                  {groupRows.map((row) => (
                    <div className={`session-turn ${row.speaker === 'candidate' ? 'is-candidate' : ''}`} key={row.id}>
                      <span className="session-turn-role">{SPEAKER_LABELS[row.speaker] || row.speaker}</span>
                      <p>{row.text}</p>
                      <button type="button" className="review-time" disabled={!playable} onClick={() => jump(row.beginMs)}>
                        {stamp(row.beginMs)}—{stamp(row.endMs)}
                      </button>
                    </div>
                  ))}
                </div>

                {isOpen && !detail && loadingGroupId !== group.id && (
                  <div className="session-group-detail">
                    <Button variant="outline" size="sm" disabled={busy} onClick={() => void onExpandDetail(group)}>
                      重新获取本题详情
                    </Button>
                  </div>
                )}

                {isOpen && detail && (
                  <div className="session-group-detail">
                    <p><strong>初答评估：</strong>{detail.initialAssessment}</p>
                    <p><strong>追问后结论：</strong>{detail.finalAssessment}</p>
                    {detail.feedback ? (
                      <div className="feedback-panel">
                        <strong>{detail.feedback.category === 'speech' ? '声音反馈' : '内容与逻辑反馈'}</strong>
                        <p>{detail.feedback.problem}</p>
                        <div className="action-callout"><span>建议调整方向</span><p>{detail.feedback.suggestion}</p></div>
                        {detail.feedback.evidence.map((ev, idx) => (
                          <div className="session-quote-row" key={`${ev.rowId}-${idx}`}>
                            <blockquote>{ev.quote}</blockquote>
                            <button type="button" className="review-time" disabled={!playable} onClick={() => jump(ev.beginMs)}>
                              {stamp(ev.beginMs)}—{stamp(ev.endMs)}{playable ? ' · 回听' : ' · 音频未保留'}
                            </button>
                          </div>
                        ))}
                        {detail.feedback.soundEvidence?.length > 0 && (
                          <EvidenceList evidence={mapSoundEvidence(detail.feedback.soundEvidence)} jump={jump} playable={playable} />
                        )}
                      </div>
                    ) : (
                      <p className="transcript-hint"><CheckCircle2 size={14} style={{ display: 'inline', verticalAlign: 'text-bottom', marginRight: 4 }} />本题已讲清或经追问补齐，不再强行挑错。</p>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
