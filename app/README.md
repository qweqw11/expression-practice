# AI 面试表达陪练 · 应用说明

应用源码位于本目录。功能介绍、界面及完整使用流程见[仓库首页](../README.md)。

## 环境与启动

需要 Node.js 24+、npm；当前在 Windows 验证。默认只绑定本机。

```bash
npm ci
npm run dev
```

页面为 http://127.0.0.1:4317，开发 API 为 4318。生产模式：

```bash
npm run build
npm start
```

## 模型配置

复制 `.env.example` 为 `.env`，填写自己的密钥；`dev` 和 `start` 脚本会在文件存在时加载它。`.env` 已被 Git 忽略。

| 变量 | 作用 |
| --- | --- |
| `DEEPSEEK_API_KEY` | 文字出题、追问、反馈 |
| `DEEPSEEK_MODEL` | 文字模型，默认 `deepseek-flash` |
| `DASHSCOPE_API_KEY` | 百炼北京地域的 ASR 与可选音频理解 |
| `SPEECH_AUDIO_ENABLED` | 设为 `0` 关闭音频理解，仍保留本地统计 |
| `DASHSCOPE_ASR_URL` | 可选北京业务空间地址，格式见 `.env.example` |

不填写密钥仍可体验固定示例。真实调用需要自行开通权限并承担模型费用。更换配置后请重启进程。页面也支持内存中的手动模型设置。

## 功能与限制

- 简历提取：PDF、DOC、DOCX、图片、TXT/Markdown，最多 10 MB；PDF 最多 6 页，背景文字最多 20,000 字。复杂多栏、扫描和文本框仍可能识别错误，必须核对。
- 语音陪练：实时 ASR，录后时间轴与核对，内容和声音反馈，必要追问；没有有效依据时不强行反馈声音问题。
- 整场复盘：最多 30 分钟、100 MB；转写按处理窗口分段，用户核对身份后按主问与追问归组，整场概览、0～3 项优先问题、按需详情和同考点练习。
- 单题复盘：保留连续本人回答选段入口，选段不超过 3 分钟。
- 声音分析：Silero VAD 在本机 CPU 运行；程序计算局部语速、重复/口癖候选与数字电平，可选调用音频理解。停顿不自动等同于紧张，方言不等同于错误。
- 记录：浏览器 localStorage 保存文字，音频仅在页面内存；刷新后不能回听旧录音。JSON 导出不包含音频或密钥。

数据传输和公网部署边界见仓库首页。目前没有自动说话人分离、跨次训练记忆总结或 TTS。

## 源码导航

| 目录 / 文件 | 内容 |
| --- | --- |
| `src/components/` | 练习、简历核对、整场与单题复盘界面 |
| `server/agent.mjs` | 陪练回合与模型输出校验 |
| `server/interview-context.mjs` | 简历出题、追问和结束规则 |
| `server/asr.mjs` / `asr-stream.mjs` | 录后与实时 Paraformer 转写 |
| `server/speech-analysis.mjs` / `vad.mjs` | 本机声音统计与检测 |
| `server/audio-model.mjs` | 可选音频理解 |
| `server/review-context.mjs` / `review-session.mjs` | 整场概览、详情与练习规则和数据合同 |
| `server/resume.mjs` | 本机简历解析与 OCR |
| `server/models/silero-vad/` | 固定版本 ONNX 模型及上游许可 |
| `server/fixtures/` | 虚构简历素材与有许可的兼容性样本 |
| `artifacts/` | 开发期示例截图与模拟/合成素材验证记录 |

## 检查

```bash
npm test
npm run build
```

2026-12-03 完整 69 项 Node 测试与生产构建通过。检查包括虚构素材解析、本地模拟模型合同、实际 ONNX 推理和状态边界；不会替使用者验证模型权限或训练效果。既有真实模型联调使用合成语音与虚构简历，不代表真实面试录音识别率。

第三方源码、模型及样本的来源见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
