/*
 * Copyright Maner·Fan
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * MCP server 新建/编辑弹窗（mcp-mgmt 票 05）：AdaptiveDialog 壳（PC 居中 Modal /
 * 移动端 BottomSheet）内的表单 + JSON 双模式——表单覆盖 stdio/http/sse 动态字段，
 * ws / OAuth 对象 / 预注册凭据等复杂配置走 JSON 通道（两态切换不丢已填数据，序列化
 * 规则归 mcpFormModel 单源）。校验前端先行拦截（名称与 daemon 同源规则），daemon
 * 400/502 的错误文案经 extractHttpDetail 透传就地展示。
 *
 * 编辑 = 同名 remove + re-add（CC 官方语义，清除已保存的 OAuth 授权）：编辑模式
 * 提交先进确认步，明示代价后才执行（spec 决策 4）。写目标恒 user scope（入口只在
 * 个人 tab；项目 tab 写入口归后续票）。
 */
import { useEffect, useState } from 'react'
import { theme as antTheme } from 'antd'
import { usePageFeedback } from '@/core/feedback/usePageFeedback'
import { useTranslation } from 'react-i18next'
import styled from '@emotion/styled'
import { Plus, X } from 'lucide-react'
import { extractHttpDetail, McpEditRecoverySchema, mcpWriteTarget, type McpEditRecovery, type McpServerInfo } from '@mobi/shared'
import { translateMessage } from '@/core/config/i18n/translate'
import { useMcpCreate, useMcpEdit } from '@/core/data/hooks/queries/useMcp'
import { useIsMobile } from '@/core/data/hooks/useMediaQuery'
import { AdaptiveDialog } from '@/ui/base/interactive/adaptiveDialog/AdaptiveDialog'
import { Button } from '@/ui/base/interactive/button/Button'
import { IconButton } from '@/ui/base/interactive/IconButton'
import { Input } from '@/ui/base/interactive/input/Input'
import { Select } from '@/ui/base/interactive/select/Select'
import {
    WRITABLE_TRANSPORTS,
    applyJsonToForm,
    ccConfigFromDraft,
    createEmptyDraft,
    draftFromServer,
    draftToCreateRequest,
    draftToEditRequest,
    prettyJson,
    retypeJsonDraft,
    validateDraft,
    type KeyValueRow,
    type McpFormDraft,
    type McpFormErrors,
    type McpFormFieldError,
    type McpFormMode,
    type WritableTransport,
} from './mcpFormModel'

const { useToken } = antTheme
type Token = ReturnType<typeof useToken>['token']

const FieldStack = styled.div`
    display: flex;
    flex-direction: column;
    gap: 14px;
`

/** 表单/JSON 模式切换（分段控件：当前档实底） */
const ModeSwitch = styled.div`
    display: inline-flex;
    align-self: flex-start;
    padding: 2px;
    border-radius: var(--radius-control);
`

const ModeOption = styled.button<{ $token: Token; $active: boolean }>`
    border: none;
    cursor: pointer;
    padding: 4px 12px;
    font-size: 12px;
    border-radius: calc(var(--radius-control) - 2px);
    color: ${p => (p.$active ? p.$token.colorText : p.$token.colorTextTertiary)};
    background: ${p => (p.$active ? p.$token.colorBgContainer : 'transparent')};
    transition: background-color 0.15s, color 0.15s;
`

const HintText = styled.div<{ $token: Token }>`
    font-size: 12px;
    line-height: 1.5;
    color: ${p => p.$token.colorTextTertiary};
`

const ErrorText = styled.div<{ $token: Token }>`
    font-size: 12px;
    line-height: 1.5;
    color: ${p => p.$token.colorError};
    overflow-wrap: anywhere;
`

/** 行组：标签行（标签 + 添加钮）+ 行列表（args / env / headers 共用骨架） */
const RowsBlock = styled.div`
    display: flex;
    flex-direction: column;
    gap: 6px;
`

const RowsHeader = styled.div`
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
`

const RowsLabel = styled.span<{ $token: Token }>`
    font-size: 12px;
    font-weight: 500;
    color: ${p => p.$token.colorTextSecondary};
`

/** 键值行容器：键 + 值 + 移除钮（args 行复用为单值 + 移除钮；移动端键值纵向堆叠） */
const FieldRow = styled.div<{ $stack: boolean }>`
    display: flex;
    align-items: center;
    gap: 6px;
    ${p => p.$stack && 'flex-direction: column; align-items: stretch;'}
`

/** 移动端行移除钮行：右对齐（窄屏下输入纵向堆叠后按钮独占一行） */
const RowTail = styled.div<{ $stack: boolean }>`
    display: flex;
    justify-content: ${p => (p.$stack ? 'flex-end' : 'center')};
`

/** JSON 模式编辑区（CC 原生配置原样编辑；mono 对齐配置回显语义） */
const JsonArea = styled.textarea<{ $token: Token }>`
    width: 100%;
    min-height: 180px;
    padding: 10px 12px;
    resize: vertical;
    border: 1px solid ${p => p.$token.colorBorder};
    border-radius: var(--radius-control);
    background: ${p => p.$token.colorBgContainer};
    color: ${p => p.$token.colorText};
    font-family: var(--font-mono, monospace);
    font-size: 12px;
    line-height: 1.6;

    &:focus {
        outline: none;
        border-color: ${p => p.$token.colorPrimary};
    }
`

/** 键值行组（env / headers 共用形态：标签 + 添加钮 + 行列表 + 键缺失就地报错）。
 *  移动端窄屏一行放不下键值双输入：键值纵向堆叠、移除钮右对齐独行（WorkspaceFormModal
 *  FolderRow 同手势） */
function KvRowsBlock(props: {
    label: string
    addLabel: string
    keyPlaceholder: string
    valuePlaceholder: string
    /** 行移除钮的可访问名 */
    removeLabel: string
    rows: KeyValueRow[]
    keyError?: string
    disabled: boolean
    onAdd: () => void
    onPatch: (index: number, part: Partial<KeyValueRow>) => void
    onRemove: (index: number) => void
}) {
    const { token } = useToken()
    const isMobile = useIsMobile()
    return (
        <RowsBlock>
            <RowsHeader>
                <RowsLabel $token={token}>{props.label}</RowsLabel>
                <Button variant="ghost" size="sm" disabled={props.disabled} onClick={props.onAdd}>
                    <Plus size={13} />
                    {props.addLabel}
                </Button>
            </RowsHeader>
            {props.rows.map((row, index) => (
                <FieldRow key={index} $stack={isMobile}>
                    <Input
                        value={row.key}
                        onChange={e => props.onPatch(index, { key: e.target.value })}
                        placeholder={props.keyPlaceholder}
                        disabled={props.disabled}
                        aria-label={`${props.label}-key-${index + 1}`}
                        style={isMobile ? undefined : { flex: 1 }}
                    />
                    <Input
                        value={row.value}
                        onChange={e => props.onPatch(index, { value: e.target.value })}
                        placeholder={props.valuePlaceholder}
                        disabled={props.disabled}
                        aria-label={`${props.label}-value-${index + 1}`}
                        style={isMobile ? undefined : { flex: 1 }}
                    />
                    <RowTail $stack={isMobile}>
                        <IconButton
                            icon={<X size={14} />}
                            variant="ghost"
                            size={28}
                            onClick={() => props.onRemove(index)}
                            title={props.removeLabel}
                            aria-label={props.removeLabel}
                            disabled={props.disabled}
                        />
                    </RowTail>
                </FieldRow>
            ))}
            {props.keyError && <ErrorText $token={token}>{props.keyError}</ErrorText>}
        </RowsBlock>
    )
}

export interface McpServerFormDialogProps {
    open: boolean
    onClose: () => void
    /** 编辑目标（缺省 = 新建）；写目标恒 user scope */
    server?: McpServerInfo | null
    /** 写后缓存直写的视角 id（个人 tab 恒 MCP_SCOPE_GLOBAL） */
    viewId: string
}

export function McpServerFormDialog({ open, onClose, server, viewId }: McpServerFormDialogProps) {
    const feedback = usePageFeedback()
    const { token } = useToken()
    const { t } = useTranslation()
    const isEdit = !!server

    const createMutation = useMcpCreate()
    const editMutation = useMcpEdit()
    const isPending = createMutation.isPending || editMutation.isPending

    // 草稿与两步确认相：编辑提交先进确认步（明示清授权代价），确认后才执行
    const [draft, setDraft] = useState<McpFormDraft>(() => (server ? draftFromServer(server) : createEmptyDraft()))
    /** 校验错误展示开关：errors 是 draft 的纯派生（提交过一次才亮——输入过程实时消错，不留 stale 快照） */
    const [showErrors, setShowErrors] = useState(false)
    const errors: McpFormErrors = showErrors ? validateDraft(draft) : {}
    /** CLI 错误就地展示，结构化恢复状态决定下一步是否仍可编辑。 */
    const [submitError, setSubmitError] = useState<{ message: string; recovery?: McpEditRecovery } | null>(null)
    const recovery = submitError?.recovery
    const needsRecovery = recovery === 'missing' || recovery === 'conflict' || recovery === 'unknown'
    /** JSON → 表单切换被拦的提示（合法 JSON 但表单不可表达） */
    const [switchError, setSwitchError] = useState<string | null>(null)
    const [phase, setPhase] = useState<'edit' | 'confirm'>('edit')

    // 打开时按目标初始化（编辑回填 / 新建重置）——仅随开合与目标切换，不追外部数据变化
    useEffect(() => {
        if (!open) return
        setDraft(server ? draftFromServer(server) : createEmptyDraft())
        setShowErrors(false)
        setSubmitError(null)
        setSwitchError(null)
        setPhase('edit')
    }, [open, server])

    const patch = (part: Partial<McpFormDraft>) => setDraft(prev => ({ ...prev, ...part }))

    /** 表单 → JSON：现字段序列化进文本（不丢已填数据）；JSON → 表单：可表达才切 */
    const switchMode = (next: McpFormMode) => {
        if (next === draft.mode) return
        setSwitchError(null)
        if (next === 'json') {
            const cc = ccConfigFromDraft(draft)
            patch({ mode: 'json', jsonText: cc ? prettyJson(cc) : draft.jsonText })
            return
        }
        const applied = applyJsonToForm(draft, draft.jsonText)
        if (!applied) {
            setSwitchError(t('settings.mcp.form.jsonNotFormable'))
            return
        }
        setDraft(applied)
        setShowErrors(false)
    }

    /** 传输类型切换：ws 无表单形态 → 落 JSON 模式；JSON 模式内切换保留字段只换 type */
    const handleTransportChange = (transport: WritableTransport) => {
        setSwitchError(null)
        if (transport === 'ws' || draft.mode === 'json') {
            setDraft(retypeJsonDraft({ ...draft, transport }, transport))
            return
        }
        patch({ transport })
    }

    /** 键值行编辑（env / headers 共用） */
    const patchRows = (field: 'env' | 'headers', rows: KeyValueRow[]) => patch({ [field]: rows } as Partial<McpFormDraft>)
    const addKvRow = (field: 'env' | 'headers') => patchRows(field, [...draft[field], { key: '', value: '' }])
    const patchKvRow = (field: 'env' | 'headers', index: number, part: Partial<KeyValueRow>) =>
        patchRows(field, draft[field].map((row, i) => (i === index ? { ...row, ...part } : row)))
    const removeKvRow = (field: 'env' | 'headers', index: number) =>
        patchRows(field, draft[field].filter((_, i) => i !== index))

    /** args 行编辑（纯字符串数组） */
    const addArg = () => patch({ args: [...draft.args, ''] })
    const patchArg = (index: number, value: string) => patch({ args: draft.args.map((a, i) => (i === index ? value : a)) })
    const removeArg = (index: number) => patch({ args: draft.args.filter((_, i) => i !== index) })

    /** 提交本体（校验已过）：成功 toast + 关窗；失败透传 daemon 文案，弹窗不关可改后重试 */
    const runMutation = async () => {
        try {
            // scope/视角策略经 mcpWriteTarget 单源投影（写目标策略随入口演进只改 shared 一处）
            const target = mcpWriteTarget(server ?? 'new', viewId)
            if (isEdit && server) {
                await editMutation.mutateAsync({
                    name: server.name,
                    request: { ...draftToEditRequest(draft, target.scope, target.workspaceId), expectedConfig: server.config },
                    viewId: target.cacheViewId,
                })
                feedback.success(t('settings.mcp.toastSaved'))
            } else {
                await createMutation.mutateAsync({ request: draftToCreateRequest(draft, target.scope, target.workspaceId), viewId: target.cacheViewId })
                feedback.success(t('settings.mcp.toastCreated'))
            }
            onClose()
        } catch (error) {
            const response = (error as { response?: { data?: { editRecovery?: unknown } } } | null)?.response?.data
            const parsed = McpEditRecoverySchema.safeParse(response?.editRecovery)
            setSubmitError({ message: extractHttpDetail(error) ?? t('settings.mcp.toastFailed'), recovery: parsed.data })
        }
    }

    /** 只在精确目标确认缺失时提供恢复；新增原定义不会覆盖外部后来添加的同名配置。 */
    const restoreOriginal = async () => {
        if (!server || recovery !== 'missing') return
        const target = mcpWriteTarget(server, viewId)
        try {
            await createMutation.mutateAsync({
                request: { mode: 'json', name: server.name, scope: target.scope, workspaceId: target.workspaceId, json: server.config },
                viewId: target.cacheViewId,
            })
            feedback.success(t('settings.mcp.editConfirm.restored'))
            onClose()
        } catch (error) {
            setSubmitError({ message: extractHttpDetail(error) ?? t('settings.mcp.toastFailed'), recovery: 'missing' })
        }
    }

    /** 主按钮：新建直接提交；编辑先过校验再进确认步（明示清授权代价） */
    const handlePrimary = async () => {
        setSubmitError(null)
        setShowErrors(true)
        if (Object.keys(validateDraft(draft)).length > 0) return
        if (isEdit) {
            setPhase('confirm')
            return
        }
        await runMutation()
    }

    const transportOptions = WRITABLE_TRANSPORTS.map(value => ({ value, label: value }))

    /** 校验错误 → 展示文案（单语义 key + 插值参数，全组件唯一 t() 消费点） */
    const errText = (e: McpFormFieldError | undefined) => e ? translateMessage(t, e) : undefined

    // ── 确认步（编辑专属：明示「清除已保存的 OAuth 授权」官方语义后才执行） ──
    if (isEdit && phase === 'confirm') {
        return (
            <AdaptiveDialog
                open={open}
                onOpenChange={next => { if (!next && !isPending) onClose() }}
                title={t('settings.mcp.editConfirm.title')}
                width={520}
                body={(
                    <FieldStack>
                        {!needsRecovery && <HintText $token={token}>{t('settings.mcp.editConfirm.warning')}</HintText>}
                        {submitError && <ErrorText $token={token}>{submitError.message}</ErrorText>}
                    </FieldStack>
                )}
                footer={(
                    <>
                        <Button variant="secondary" disabled={isPending} onClick={needsRecovery ? onClose : () => { setSubmitError(null); setPhase('edit') }}>
                            {needsRecovery ? t('common.close') : t('settings.mcp.editConfirm.back')}
                        </Button>
                        {recovery === 'missing' && (
                            <Button variant="primary" loading={isPending} onClick={restoreOriginal}>
                                {t('settings.mcp.editConfirm.restore')}
                            </Button>
                        )}
                        {!needsRecovery && (
                            <Button variant="danger" loading={isPending} onClick={runMutation} data-testid="mcp-edit-confirm">
                                {t('settings.mcp.editConfirm.confirm')}
                            </Button>
                        )}
                    </>
                )}
            />
        )
    }

    // ── 表单 / JSON 双模式 body ──
    const body = (
        <FieldStack>
            <Input
                label={t('settings.mcp.form.name')}
                value={draft.name}
                onChange={e => patch({ name: e.target.value })}
                placeholder={isEdit ? undefined : t('settings.mcp.form.namePlaceholder')}
                error={errText(errors.name)}
                disabled={isEdit || isPending}
                // 编辑 = 同名 remove + re-add：名字是身份不可改（改名即另一 server）
                title={isEdit ? t('settings.mcp.form.nameFixed') : undefined}
                aria-label={t('settings.mcp.form.name')}
            />
            <Select
                label={t('settings.mcp.form.transport')}
                ariaLabel={t('settings.mcp.form.transport')}
                value={draft.transport}
                onValueChange={handleTransportChange}
                options={transportOptions}
                disabled={isPending}
            />

            <div>
                <ModeSwitch role="group" aria-label={t('settings.mcp.form.modeAria')} style={{ background: token.colorFillQuaternary }}>
                    <ModeOption
                        $token={token}
                        $active={draft.mode === 'form'}
                        type="button"
                        aria-pressed={draft.mode === 'form'}
                        disabled={isPending}
                        onClick={() => switchMode('form')}
                    >
                        {t('settings.mcp.form.modeForm')}
                    </ModeOption>
                    <ModeOption
                        $token={token}
                        $active={draft.mode === 'json'}
                        type="button"
                        aria-pressed={draft.mode === 'json'}
                        disabled={isPending}
                        onClick={() => switchMode('json')}
                    >
                        {t('settings.mcp.form.modeJson')}
                    </ModeOption>
                </ModeSwitch>
                {switchError && <ErrorText $token={token}>{switchError}</ErrorText>}
            </div>

            {draft.mode === 'json' ? (
                <>
                    <HintText $token={token}>{t('settings.mcp.form.jsonHint')}</HintText>
                    <JsonArea
                        $token={token}
                        value={draft.jsonText}
                        onChange={e => { setSwitchError(null); patch({ jsonText: e.target.value }) }}
                        aria-label={t('settings.mcp.form.modeJson')}
                        data-testid="mcp-json-textarea"
                        disabled={isPending}
                        spellCheck={false}
                    />
                    {errors.json && <ErrorText $token={token}>{errText(errors.json)}</ErrorText>}
                </>
            ) : draft.transport === 'stdio' ? (
                <>
                    <Input
                        label={t('settings.mcp.form.command')}
                        value={draft.command}
                        onChange={e => patch({ command: e.target.value })}
                        placeholder={t('settings.mcp.form.commandPlaceholder')}
                        error={errText(errors.command)}
                        disabled={isPending}
                    />
                    <RowsBlock>
                        <RowsHeader>
                            <RowsLabel $token={token}>{t('settings.mcp.form.args')}</RowsLabel>
                            <Button variant="ghost" size="sm" disabled={isPending} onClick={addArg}>
                                <Plus size={13} />
                                {t('settings.mcp.form.argsAdd')}
                            </Button>
                        </RowsHeader>
                        {draft.args.map((arg, index) => (
                            <FieldRow key={index} $stack={false}>
                                <Input
                                    value={arg}
                                    onChange={e => patchArg(index, e.target.value)}
                                    placeholder={t('settings.mcp.form.argsPlaceholder')}
                                    disabled={isPending}
                                    aria-label={`${t('settings.mcp.form.args')}-${index + 1}`}
                                    style={{ flex: 1 }}
                                />
                                <IconButton
                                    icon={<X size={14} />}
                                    variant="ghost"
                                    size={28}
                                    onClick={() => removeArg(index)}
                                    title={t('settings.mcp.form.removeRow')}
                                    aria-label={t('settings.mcp.form.removeRow')}
                                    disabled={isPending}
                                />
                            </FieldRow>
                        ))}
                    </RowsBlock>
                    <KvRowsBlock
                        label={t('settings.mcp.form.env')}
                        addLabel={t('settings.mcp.form.envAdd')}
                        keyPlaceholder={t('settings.mcp.form.envKeyPlaceholder')}
                        valuePlaceholder={t('settings.mcp.form.envValuePlaceholder')}
                        removeLabel={t('settings.mcp.form.removeRow')}
                        rows={draft.env}
                        keyError={errText(errors.envKey)}
                        disabled={isPending}
                        onAdd={() => addKvRow('env')}
                        onPatch={(i, part) => patchKvRow('env', i, part)}
                        onRemove={i => removeKvRow('env', i)}
                    />
                </>
            ) : (
                <>
                    <Input
                        label={t('settings.mcp.form.url')}
                        value={draft.url}
                        onChange={e => patch({ url: e.target.value })}
                        placeholder={t('settings.mcp.form.urlPlaceholder')}
                        error={errText(errors.url)}
                        disabled={isPending}
                    />
                    <KvRowsBlock
                        label={t('settings.mcp.form.headers')}
                        addLabel={t('settings.mcp.form.headersAdd')}
                        keyPlaceholder={t('settings.mcp.form.headerKeyPlaceholder')}
                        valuePlaceholder={t('settings.mcp.form.headerValuePlaceholder')}
                        removeLabel={t('settings.mcp.form.removeRow')}
                        rows={draft.headers}
                        keyError={errText(errors.headerKey)}
                        disabled={isPending}
                        onAdd={() => addKvRow('headers')}
                        onPatch={(i, part) => patchKvRow('headers', i, part)}
                        onRemove={i => removeKvRow('headers', i)}
                    />
                </>
            )}

            {submitError && <ErrorText $token={token}>{submitError.message}</ErrorText>}
        </FieldStack>
    )

    return (
        <AdaptiveDialog
            open={open}
            onOpenChange={next => { if (!next && !isPending) onClose() }}
            title={isEdit ? t('settings.mcp.form.editTitle') : t('settings.mcp.form.createTitle')}
            width={520}
            body={body}
            footer={(
                <>
                    <Button variant="secondary" disabled={isPending} onClick={onClose}>
                        {t('common.cancel')}
                    </Button>
                    <Button
                        variant="primary"
                        loading={isPending}
                        onClick={handlePrimary}
                        data-testid="mcp-form-submit"
                    >
                        {isEdit ? t('common.save') : t('settings.mcp.form.createBtn')}
                    </Button>
                </>
            )}
        />
    )
}
