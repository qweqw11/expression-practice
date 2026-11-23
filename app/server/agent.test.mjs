import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { runTurn, validateOutput } from './agent.mjs';
import { DEMO_BACKGROUND, DEMO_ANSWERS } from '../shared-demo.js';
import { localProvider, publicProvider, resolveProvider } from './provider.mjs';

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
});
test('拒绝模型伪造的原话依据以及过早结束训练', () => {
  const input = { ...initial, stage: 'answer', answer: '我负责用户访谈。' };
  const output = { message: '反馈', feedback: { quote: '我负责销售', problem: '问题', action: '动作', check: '检查' }, nextStage: 'followup', question: '下一题', target: '目标' };
  assert.throws(() => validateOutput(output, input), /引文不在/);
  assert.throws(() => validateOutput({ ...output, feedback: null, nextStage: 'complete' }, input), /阶段不符合/);
});
test('API 未配置时明确报错，不自动退回固定回答', async () => {
  await assert.rejects(runTurn({ ...initial, mode: 'api' }), /先填写/);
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
    }) } }] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const speech = { rawText: '嗯，我做调研。', textEdited: true, durationMs: 2000, model: 'contract-asr',
      words: [{ text: '嗯', punctuation: '，', beginMs: 100, endMs: 400 }] };
    const result = await runTurn({ ...initial, mode: 'api', speech }, {
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'contract-test', apiKey: 'test-only-not-a-real-key',
    });
    assert.equal(result.nextStage, 'answer');
    assert.equal(requests[0].path, '/v1/chat/completions');
    assert.equal(requests[0].auth, 'Bearer test-only-not-a-real-key');
    assert.ok(requests[0].body.messages[1].content.includes(DEMO_BACKGROUND));
    assert.ok(requests[0].body.messages[1].content.includes('contract-asr'));
    assert.ok(requests[0].body.messages[0].content.includes('不虚构识别置信度'));
    assert.ok(!JSON.stringify(result).includes('test-only-not-a-real-key'));
    assert.ok(!requests[0].body.messages[1].content.includes('test-only-not-a-real-key'));
  } finally { await new Promise((resolve) => server.close(resolve)); }
});
