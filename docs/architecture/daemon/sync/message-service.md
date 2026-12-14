# MessageService

**文件**: [`packages/daemon/src/sync/messageService.ts`](/packages/daemon/src/sync/messageService.ts)

消息服务，处理消息的分页查询和发送。

## 架构

```mermaid
flowchart TB
    subgraph MessageService
        getMessagesPage[getMessagesPage]
        getMessagesAfter[getMessagesAfter]
        getSidechainMessages[getSidechainMessages]
        sendMessage[sendMessage]
        markMessagesPushed[markMessagesPushed]
        cancelQueuedMessage[cancelQueuedMessage]
    end

    subgraph 依赖
        Store[Store<br/>MessageStore]
        IO[Socket.IO<br/>/cli namespace]
        Publisher[EventPublisher]
    end

    WebAPI[Web API] -->|分页查询| getMessagesPage
    WebAPI -->|增量获取| getMessagesAfter
    WebAPI -->|Sidechain 查询| getSidechainMessages
    WebAPI -->|发送消息| sendMessage
    WebAPI -->|取消排队| cancelQueuedMessage
    SocketHandler[CLI Socket Handler] -->|排队消息已 push| markMessagesPushed

    getMessagesPage --> Store
    getMessagesAfter --> Store
    getSidechainMessages --> Store
    sendMessage --> Store
    sendMessage --> IO
    sendMessage --> Publisher
    markMessagesPushed --> Store
    markMessagesPushed --> Publisher
    cancelQueuedMessage --> Store

    Publisher -->|message-received| SSE[SSEManager]
    SSE -->|推送| Web[Web 客户端]
    IO -->|update| CLI[CLI 客户端]
```

## 核心方法

| 方法 | 作用 |
|------|------|
| `getMessagesPage()` | 分页获取消息（支持向上翻页，首页 out-of-band 钉入排队消息） |
| `getMessagesAfter()` | 获取指定序号后的消息（增量同步） |
| `getSidechainMessages()` | 获取指定 toolUseId 的 Sidechain 消息 |
| `sendMessage()` | 发送消息 |
| `markMessagesPushed()` | 把 localId 对应的 queued 消息推进为 pushed（`lifecycle`/`lifecycleAt` 落库，first-write-wins） |
| `cancelQueuedMessage()` | 取消仍排队的消息（物理删除）；已 push 的不动 |
| `cancelAllQueuedMessages()` | 批量取消该会话所有 queued 消息（物理删除，返回条数）；abort `stopKind` 含清队列档时由 daemon 受理侧触发（批次 A） |

## Web 出口

实时广播和历史查询都经 `toDecryptedMessage` / `stripEgressContent` 投影展示副本。文件变更回执若明确标记结果被插件改写，按工具调用 ID 排除附带、不可确认的差异和相关内容；同批未被改写且能归属的回执不受影响。此步骤不修改落库消息，也不参与会话宿主的整轮变更采集或封口归档。

## 消息发送流程

```mermaid
sequenceDiagram
    participant Web as Web 客户端
    participant API as HTTP API
    participant MS as MessageService
    participant Store as MessageStore
    participant IO as Socket.IO
    participant Pub as EventPublisher
    participant CLI as CLI 客户端
    participant SSE as SSEManager

    Web->>API: POST /api/sessions/:id/messages
    API->>MS: sendMessage()
    MS->>Store: addMessage()
    Store-->>MS: msg
    MS->>IO: emit('session-update', new-message)
    IO-->>CLI: 推送消息
    MS->>Pub: emit('message-received')
    Pub->>SSE: broadcast()
    SSE-->>Web: SSE 推送
```

### sendMessage 详细流程

```mermaid
flowchart TB
    send[sendMessage] --> build[构建消息内容]
    build --> store[Store.addMessage<br/>持久化]
    store --> socket[IO.emit update<br/>通知 CLI]
    socket --> publisher[Publisher.emit<br/>message-received]
    publisher --> sse[SSE 广播<br/>通知 Web]
```

**消息内容格式**（2026-08-27 block 化：`sendMessage({content, localId?, sentFrom?})` 先经 shared `normalizeUserContent` 把 string / 旧平铺对象 / 新格式三形态归一为 block 数组，无效内容抛错由路由层回 400）：

```typescript
{
    role: 'user',
    content: UserContentBlock[],   // text/image/document/quote 四型（AG-UI 对齐），写入恒为数组
    meta: {
        sentFrom: 'webapp' | 'cli'
    }
}
```

入参带 `origin` 时 meta 上会多出跨会话标注（`crossSession` / `fromSessionId`，形状由 shared `inboundOrigin.ts` 单点产出）。**标注本身决定这条消息不进投递队列**（`lifecycle=null`，判据见 shared `isQueueableUserSubmission` 判据②）——`sentFrom` 写什么值都不改变这个结论，它只是存量行形状。

同一个 `origin` 还决定另一件事：来源是 **mobi 自己投递**的（shared `isMobiDelivered`，即带 `fromSessionId`）时**不向 CLI 房间回灌 `new-message`**——那条路径已由 `push-agent-message` RPC 把消息推进目标 CLI 的 input stream，再回灌一次就是同一句话投两遍。判据与 CLI 侧的重连 backfill 守卫同源（先前由调用方传一个 `skipCliEcho` 布尔标志表达，2026-09-13 架构清理时删除：只有一处调用点会传它，却让「什么时候该省这次 emit」多出一个事实）。

### 首条 Web 消息与会话标题

`initializeSessionTitle` 是首发命名的唯一规则：仅无名、没有更早用户消息的会话采用首条用户正文；取首个非空行的第一句话，最多 24 个可见字符，超出加 `…`。附件、引用和系统消息不生成标题；已撤销的历史首条仍算历史。

初始标题在首条消息受理时写入 `metadata.name`，不等待模型。普通发送和带首条消息创建各自在受理时用 shared `normalizeUserContent` 归一一次，再共用 `MessageService` 的消息写入、首句命名和 reload 命令观测。创建事务内只写入，提交后才观测 `/reload-skills`、`/reload-plugins`，重试和补投不重复观测；其首消息仍由宿主附着补投。先创建再发送则在写入标题后由 `SyncEngine` 刷新会话缓存并发布 `session-updated`。初始标题不写 `summary`；用户手动重命名或模型调用 `change_title` 仍走原有路径，后续普通消息不重命名。

## 分页查询

### getMessagesPage

```
GET /api/sessions/:id/messages?limit=50&beforeSeq=100
```

**返回结构**：

```typescript
{
    messages: DecryptedMessage[],
    page: {
        limit: number,
        beforeSeq: number | null,
        nextBeforeSeq: number | null,
        hasMore: boolean
    }
}
```

**首页 out-of-band 钉入**：`beforeSeq` 为 null（首页）时，额外查询仍排队的本地 user 消息（`lifecycle = 'queued'`，`getUnsubmittedLocalMessages`），追加到列表尾部。这些消息不参与 `nextBeforeSeq`/`hasMore` 计算，仅保证悬浮条可见。

**byPosition 分页**：消息按 `position_at DESC, seq DESC` 排序分页（`idx_messages_session_position` 索引），翻页游标取页内最老消息的 seq（`nextBeforeSeq`，不分 lifecycle）。

### getMessagesAfter

```
GET /api/sessions/:id/messages/after?afterSeq=100&limit=50
```

用于增量同步，获取指定序号之后的新消息。

## 事件发布

| 方法入口 | 触发点 | 事件类型 | 说明 |
|----------|--------|----------|------|
| `sendMessage` | 用户发送消息 | `message-received` | 包含完整消息内容 |
| `markMessagesPushed` | CLI push 排队消息（`messages-facts` pushed fact，旧 `messages-submitted` 兼容受理）/ session-end force-push | `messages-submitted` | `localIds` + `submittedAt`（即 push 时刻），Web 据此把悬浮消息翻为正式消息 |
