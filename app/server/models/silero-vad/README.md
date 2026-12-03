# Silero VAD

上游：https://github.com/snakers4/silero-vad

固定版本：v6.2.1，commit `7e30209a3e901f9842f81b225f3e93d8199902b1`。

文件：上游 `src/silero_vad/data/silero_vad.onnx`，2,327,524 字节。

SHA256：`1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3`。

许可：MIT，完整原文见同目录 LICENSE。

本项目通过 onnxruntime-node 在 CPU 上运行；16kHz 单声道，512 样本一帧，沿用上游 64 样本上下文和递归状态接口。阈值 0.5 / 0.35，最短语音 250ms，分隔静音 500ms。输出为模型检测的语音范围，不等于停顿意图或心理判断。
