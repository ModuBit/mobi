# `mobi secrets run`

从[临时敏感信息](/docs/architecture/daemon/web/api/temporary-secrets.md)获取已经授权的值，只交给显式启动的本机命令。在会话宿主的 Agent Bash 中仍走原命令审批；用户也可在聊天中输入 `! mobi secrets run …`，目标仍由原沙箱执行。普通终端不因持有通用 CLI token 而能取值。

项目引用文件（如 `.env.test.refs`）只写映射，不写原文：

```dotenv
SERVICE_KEY=mobi-secret://sample-service
```

```bash
mobi secrets run --env-file .env.test.refs -- python scripts/check.py
```

支持空行和整行注释。不会按 Shell 脚本求值。所有引用必须同时可用，少一项就不启动目标，不继承该项的旧值。目标维持当前目录、argv 和退出状态；只有目标及其自然继承链取得对应环境变量。stdout、stderr 分别按本次取到的原文流式遮盖，支持多行和跨输出分片。取消、信号终止或输出异常时，丢弃尚不能确定安全的流末片段；不会阻止获准目标主动改写、复制或外发。

聊天 `!` 的专用转交只用于可静态解析的单条命令，不支持 Shell 展开、管道、重定向或复合命令。固定短命生产者只接引用批次，使用一次性匿名管道送到沙箱内的 runner；不会接收目标 argv、读取引用文件或开放沙箱网络。目标不会继承内部取值管道。
