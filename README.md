# AI 面试表达陪练

面向面试准备者的中文表达练习工具：根据简历提问，用语音回答，通过原话反馈和针对性练习改进表达。

支持两条链路：简历语音陪练，以及整场面试录音复盘。当前为持续迭代的早期可用版本，默认在本地运行，使用者自行配置模型 API。

## 功能

- 简历陪练：上传并核对简历，按个人经历出题；回答后仅对没讲清的地方追问，再给内容和声音反馈。
- 面试复盘：上传录音，核对转写与说话人，按主问和追问整理问答，给出最多三项优先改进问题；按需展开详情和同考点练习。
- 声音观察：实时转写、时间定位、局部语速、口癖与重复候选、停顿范围及可选音频理解；反馈关联可回听的证据。
- 记录：在当前浏览器保存文字训练记录，支持 JSON 导出；音频只保留在当前页面内存。

没有明确问题时不强行挑错；正常停顿、口音或方言本身不视为错误。模型输出需要人工核对，不承诺面试通过率或量化训练效果。

## 界面示例

以下为开发期截图，最新页面包含简历上传与录音复盘入口。

![桌面界面](app/artifacts/ui-refresh-desktop-20261130.png)

## 快速开始

需要 Node.js 24 或更高版本、npm，以及支持麦克风录音的浏览器。当前在 Windows 本机完成验证，其他系统尚未完整验收。

```bash
git clone https://github.com/qweqw11/expression-practice.git
cd expression-practice/app
npm ci
npm run dev
```

浏览器打开 <http://127.0.0.1:4317>。开发 API 使用端口 4318，请确保两个端口未被占用。

未配置模型时，可以先查看固定示例；示例使用虚构素材与预设反馈，不代表真实模型判断。

### 配置真实模型

将 `app/.env.example` 复制为同目录 `.env`，填写自己的密钥，然后重启 `npm run dev`：

```dotenv
DEEPSEEK_API_KEY=
DEEPSEEK_MODEL=deepseek-flash
DASHSCOPE_API_KEY=
SPEECH_AUDIO_ENABLED=1
```

- `DEEPSEEK_API_KEY`：文字出题、追问与反馈。模型名可通过 `DEEPSEEK_MODEL` 修改，也可在页面设置兼容 Chat Completions 的服务。
- `DASHSCOPE_API_KEY`：阿里云百炼北京地域的 Paraformer 语音识别与可选 Qwen 音频理解；需要相应调用权限。其他地域暂未适配。
- `SPEECH_AUDIO_ENABLED=0`：关闭额外音频理解，保留转写及本机 VAD、统计分析。

模型 API 由使用者自行开通和付费；仓库不附带密钥或公共模型额度。默认文字模型为 `deepseek-flash`，语音识别为 `paraformer-realtime-v2`，音频理解为 `qwen3.8-omni-flash`；可用性和权限以自己的服务账号为准。

## 如何使用

### 简历陪练

上传 PDF、DOC、DOCX、JPG/JPEG、PNG、WebP 或 TXT/Markdown → 核对提取文字 → 开始真实陪练 → 语音作答 → 核对转写 → 必要追问与反馈 → 换题或针对性练习。

### 录音复盘

进入「录音复盘」→ 上传已有录音 → 可选补充简历 → 转写 → 人工核对说话人和文字 → 生成整场概览 → 查看最多三项优先问题 → 展开详情或练习新题。

当前没有自动说话人分离，必须核对哪些片段属于面试者；同时保留单题选段复盘入口。

## 构建与检查

在 `app/` 中运行：

```bash
npm test
npm run build
npm start
```

生产模式仍只绑定本机，访问 <http://127.0.0.1:4317>。本次开源提供源码及本地运行方式，不提供公共在线托管。

2026-12-03：69 项 Node 测试与生产构建通过。自动测试主要验证流程、数据合同、转写解析和证据边界，不等同于真实用户训练效果验证。

## 数据与当前边界

- 简历在本机提取/OCR，核对后的背景与回答会发送给所选文字模型；转写和音频理解会向相应模型服务发送音频。
- 文字记录位于当前浏览器 localStorage；同一浏览器配置下其他使用者可能看到记录。录音、临时转写草稿刷新后丢失，重要文字请先导出。
- 时间信息来自 ASR 或处理窗口，不将缺失时间伪装为精确逐字对齐，不凭文字推断声音或心理状态。
- 上传录音最多 30 分钟、100 MB；浏览器是否能解码取决于实际编码。转写、说话人核对、模型归组和诊断都可能出错。
- 仅适合本机单用户使用。目前没有登录、多租户隔离、线上限流计费或公网部署方案；手机浏览器实际录音与远程访问仍待验证。
- 仓库不包含真实用户简历、录音、个人求职口述稿或密钥。

## 技术与文档

React / Vite / Tailwind CSS / shadcn/ui；Node.js / LangGraph；DeepSeek；Paraformer；Silero VAD / ONNX Runtime；Qwen 音频理解；PDF.js / Mammoth / word-extractor / Tesseract.js。

- [产品思路与反馈规则](docs/PRODUCT.md)
- [应用启动、配置与目录](app/README.md)
- [第三方组件与许可](app/THIRD_PARTY_NOTICES.md)
- [MIT 许可证](LICENSE)

欢迎通过 [Issues](https://github.com/qweqw11/expression-practice/issues) 反馈问题。请提供操作步骤、预期和实际结果；示例请使用虚构内容，不要提交密钥、真实简历或面试录音。
