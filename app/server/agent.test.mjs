import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { runTurn, validateOutput } from './agent.mjs';
import { DEMO_BACKGROUND, DEMO_ANSWERS } from '../shared-demo.js';
import { localProvider, publicProvider, resolveProvider } from './provider.mjs';
import { trainingHistory } from '../shared-context.js';
import { resumeEvidence, countQuestionCharacters, MAX_QUESTION_CHARACTERS } from './interview-context.mjs';

const card = { basis: '产品经理实习', competency: '个人贡献', observe: '本人具体行动',
  passCriteria: '能区分本人工作与团队工作', followupWhen: '只有团队行动，没有本人具体动作' };

test('本机服务提供配置但不返回密钥，且不向其他地址发送本机密钥', () => {
  const configured = localProvider({ DEEPSEEK_API_KEY: 'test-only-local-key' });
  assert.equal(localProvider({}), null);
  assert.deepEqual(publicProvider(configured), { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' });
  assert.ok(!JSON.stringify(publicProvider(configured)).includes('test-only-local-key'));
  assert.equal(resolveProvider({ baseUrl: 'https://api.deepseek.com', apiKey: '' }, configured).apiKey, 'test-only-local-key');
  assert.throws(() => resolveProvider({ baseUrl: 'https://other.example' }, configured), /只用于/);
  const custom = { baseUrl: 'https://other.example', model: 'custom', apiKey: 'test-only-custom-key' };
  assert.equal(resolveProvider(custom, configured), custom);
});

const initial = { mode: 'demo', background: DEMO_BACKGROUND, stage: 'initial' };
test('完整示例经由 graph 完成追问、重答和换题，所有反馈都有本轮原话依据', async () => {
  let result = await runTurn(initial);
  assert.equal(result.nextStage, 'answer');
  assert.equal(result.feedback, null);
  const stages = ['followup', 'retry', 'transfer', 'complete'];
  for (let index = 0; index < DEMO_ANSWERS.length; index += 1) {
    const answer = DEMO_ANSWERS[index];
    result = await runTurn({ ...initial, stage: result.nextStage, answer, question: result.question, target: result.target });
    assert.equal(result.nextStage, stages[index]);
    assert.ok(answer.includes(result.feedback.quote));
  }
});
test('演示模式收到真实回答时不伪造分析，保持当前题目和阶段', async () => {
  const result = await runTurn({ ...initial, stage: 'answer', question: '请介绍你的项目', answer: '我正在做表达训练工具。' });
  assert.equal(result.feedback, null);
  assert.equal(result.nextStage, 'answer');
  assert.equal(result.question, '请介绍你的项目');
  assert.match(result.message, /不会判断/);
  assert.match(result.message, /本轮是示例演示/);
  assert.match(result.message, /用真实模型分析这题/);
  assert.doesNotMatch(result.message, /没有接入分析模型/);
});
test('拒绝模型伪造的原话依据以及过早结束训练', () => {
  const input = { ...initial, stage: 'answer', answer: '我负责用户访谈。' };
  const output = { message: '反馈', feedback: { quote: '我负责销售', problem: '问题', action: '动作', check: '检查' }, nextStage: 'followup', question: '下一题', target: '目标' };
  assert.throws(() => validateOutput(output, input), /引文不在/);
  assert.throws(() => validateOutput({ ...output, feedback: null, nextStage: 'complete' }, input), /阶段不符合/);
});

test('真实出题必须有背景原文依据和考点，不把模型编造的依据交给用户', () => {
  const input = { ...initial, mode: 'api', background: '产品经理实习，负责报名表单。' };
  const output = { message: '题目', feedback: null, nextStage: 'answer', question: '你负责表单的哪部分？', target: '说明本人行动' };
  assert.throws(() => validateOutput(output, input), /缺少简历依据/);
  assert.throws(() => validateOutput({ ...output, questionCard: { ...card, basis: '提升转化率50%' } }, input), /依据不在背景原文/);
  const valid = validateOutput({ ...output, questionCard: card }, input);
  assert.equal(valid.questionCard.basis, '产品经理实习');
  // PDF wraps and punctuation cannot be silently rewritten by the model.
  const numbered = validateOutput({ ...output, questionCard: { ...card, basisId: 'R1', basis: '模型改写' } }, input);
  assert.equal(numbered.questionCard.basis, input.background);
  assert.throws(() => validateOutput({ ...output, questionCard: { ...card, basisId: 'R999' } }, input), /编号不存在/);
  const wrapped = '参与任务设计，\n补充追问规则。评测尚未完成。';
  assert.deepEqual(resumeEvidence(wrapped).map(({ quote }) => quote), ['参与任务设计，\n补充追问规则。', '评测尚未完成。']);
  assert.ok(resumeEvidence(wrapped).every(({ quote }) => wrapped.includes(quote)));
  const retry = { ...input, stage: 'retry', answer: '我删除了重复字段。', questionCard: card };
  assert.throws(() => validateOutput({ ...output, nextStage: 'transfer',
    questionCard: { ...card, competency: '优先级' } }, retry), /改变了本轮考点/);
  assert.equal(validateOutput({ ...output, nextStage: 'transfer', questionCard: card }, retry).nextStage, 'transfer');
});
test('API 未配置时明确报错，不自动退回固定回答', async () => {
  await assert.rejects(runTurn({ ...initial, mode: 'api' }), /先填写/);
});
test('真实陪练允许补充后直接换新题、新考点或结束，不强制重答及同考点迁移', () => {
  const input = { ...initial, mode: 'api', stage: 'followup', background: '产品经理实习',
    answer: '我负责表单字段设计，删除了重复填写学院的字段。', questionCard: card };
  const output = { message: '本人动作已说明。接下来换一个考点。', feedback: null,
    nextStage: 'answer', question: '报名表单里，你为何先改重复字段？', target: '说明优先级依据',
    questionCard: { ...card, competency: '优先级' } };
  assert.equal(validateOutput(output, input).nextStage, 'answer');
  assert.equal(validateOutput(output, input).questionCard.competency, '优先级');
  assert.equal(validateOutput({ ...output, nextStage: 'complete', question: '', questionCard: null }, input).nextStage, 'complete');
  // Legacy retry records can also leave the old forced training sequence.
  assert.equal(validateOutput(output, { ...input, stage: 'retry' }).nextStage, 'answer');
});
test('真实题目按去标点和空格后的字符数限30字，覆盖首问、追问、重答和换题，不截断', () => {
  assert.equal(countQuestionCharacters('你用 AI、ASR 2.0，怎么测？'), 12);
  assert.equal(countQuestionCharacters('为什么？\n 你怎么做？'), 7);
  const short = '为什么选它？';
  for (const [stage, nextStage] of [['initial', 'answer'], ['answer', 'followup'], ['followup', 'retry'], ['retry', 'transfer'], ['transfer', 'followup']]) {
    const input = { ...initial, mode: 'api', background: '产品经理实习', stage, answer: '我负责访谈。', questionCard: card };
    const raw = { message: '反馈说明可独立于题目展示，不受题目长度限制。', feedback: null,
      nextStage, target: '讲清个人行动', questionCard: card, question: '问'.repeat(MAX_QUESTION_CHARACTERS) + '？' };
    assert.equal(validateOutput(raw, input).question, raw.question);
    assert.throws(() => validateOutput({ ...raw, question: '问'.repeat(MAX_QUESTION_CHARACTERS + 1) }, input), /超过30字/);
    assert.equal(validateOutput({ ...raw, question: short }, input).question, short);
  }
});
test('空背景和空回答被拒绝', async () => {
  await assert.rejects(runTurn({ ...initial, background: ' ' }));
  await assert.rejects(runTurn({ ...initial, stage: 'answer', answer: ' ' }), /先录音/);
});
test('兼容 API 适配发送必要上下文、解析结构结果，密钥不进入 graph 输出', async () => {
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    requests.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
      message: '请介绍你负责的一次用户访谈。', feedback: null,
      nextStage: 'answer', question: '请介绍你负责的一次用户访谈。', target: '讲清本人行动',
      questionCard: { ...card, basis: DEMO_BACKGROUND.slice(0, 12) },
    }) } }] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const speech = { rawText: '嗯，我做调研。', textEdited: true, durationMs: 2000, model: 'contract-asr',
      words: [{ text: '嗯', punctuation: '，', beginMs: 100, endMs: 400 }] };
    const feedback = { quote: '我们改了表单', problem: '本人动作未说明', action: '只补充本人改动', check: '指出本人修改的一项内容即可' };
    const history = trainingHistory([{ role: 'assistant', text: '请补充本人动作', stage: 'answer',
      question: '你本人修改了什么？', questionCard: card, feedback, audioUrl: 'blob:private-audio', apiKey: 'never-send-this' }]);
    const result = await runTurn({ ...initial, mode: 'api', speech, history, questionCard: card }, {
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'contract-test', apiKey: 'test-only-not-a-real-key',
    });
    assert.equal(result.nextStage, 'answer');
    assert.equal(requests[0].path, '/v1/chat/completions');
    assert.equal(requests[0].auth, 'Bearer test-only-not-a-real-key');
    assert.ok(requests[0].body.messages[1].content.includes(DEMO_BACKGROUND));
    assert.ok(requests[0].body.messages[1].content.includes('contract-asr'));
    assert.ok(requests[0].body.messages[0].content.includes('不虚构识别置信度'));
    assert.ok(requests[0].body.messages[0].content.includes('首问优先10至25字，追问优先5至15字'));
    assert.ok(!requests[0].body.messages[0].content.includes('30至80字'));
    const sent = JSON.parse(requests[0].body.messages[1].content);
    assert.deepEqual(sent.history[0].feedback, feedback);
    assert.deepEqual(sent.questionCard, card);
    assert.deepEqual(sent.history[0].questionCard, card);
    assert.equal(sent.history[0].question, '你本人修改了什么？');
    assert.ok(!JSON.stringify(sent).includes('blob:private-audio'));
    assert.ok(!JSON.stringify(sent).includes('never-send-this'));
    assert.ok(!JSON.stringify(result).includes('test-only-not-a-real-key'));
    assert.ok(!requests[0].body.messages[1].content.includes('test-only-not-a-real-key'));
  } finally { await new Promise((resolve) => server.close(resolve)); }
});
