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

import { useMemo, useState, useEffect, useCallback, useRef } from 'react'
import { Alert, Form } from 'antd'
import { usePageFeedback } from '@/core/feedback/usePageFeedback'
import { Radio } from '@/ui/base/interactive/radio/Radio'
import { Input } from '@/ui/base/interactive/input/Input'
import { Button } from '@/ui/base/interactive/button/Button'
import { AdaptiveDialog } from '@/ui/base/interactive/adaptiveDialog/AdaptiveDialog'
import { Combobox } from '@/ui/base/interactive/combobox/Combobox'
import { useTranslation } from 'react-i18next'
import { FolderOutlined, HomeOutlined, MinusOutlined, PlusOutlined } from '@ant-design/icons'
import { Folder } from 'lucide-react'
import { validateWorkspaceFolders, type WorkspaceFolder, type WorkspaceFoldersError } from '@mobi/shared'
import { useDaemonStatus } from '@/core/data/hooks/queries/useDaemonStatus'
import { useCreateWorkspace, useUpdateWorkspace } from '@/core/data/hooks/mutations/useWorkspaceMutations'
import { useDirectoryListing } from '@/core/data/hooks/useDirectoryListing'
import { useIsMobile } from '@/core/data/hooks/useMediaQuery'
import type { Workspace } from '@/core/data/api/types'
import { basename, isPathWithinHomeDir, normalizeDirectoryPath } from '@/core/utils/path'

/** 只展开宿主主目录缩写，保留输入末尾的 / 供目录补全；服务端仍负责权威校验。 */
function resolveFolderInput(input: string, homeDir?: string): string {
    const path = input.trim()
    if (!homeDir || !/^~(?:\/|$)/.test(path)) return path
    const home = normalizeDirectoryPath(homeDir)
    return path === '~' ? home : `${home === '/' ? '' : home}${path.slice(1)}`
}

/**
 * folders 结构错误码 → i18n key（shared 只出码不出文案，见 WorkspaceFoldersError 注释）；
 * 空/primary 错误共用一条提示，空路径单独提示更具体
 */
const FOLDERS_ERROR_I18N: Record<WorkspaceFoldersError, string> = {
    empty: 'workspace.foldersInvalid',
    no_primary: 'workspace.foldersInvalid',
    multi_primary: 'workspace.foldersInvalid',
    empty_path: 'workspace.folderPathRequired',
}

/** 可编辑的文件夹行：带稳定 key（路径可编辑且可重复，不能当 React key） */
interface EditableFolder extends WorkspaceFolder {
    key: number
}

interface FolderRowProps {
    homeDir: string | undefined
    folder: WorkspaceFolder
    /** 是否允许移除（至少保留一行，空列表由校验兜底提示） */
    canRemove: boolean
    disabled: boolean
    onPathChange: (path: string) => void
    onPrimaryChange: () => void
    onRemove: () => void
}

/** 单个文件夹行：路径输入（子目录补全）+ 主目录 Radio + 移除按钮（移动端纵向堆叠） */
function FolderRow({
    homeDir, folder, canRemove, disabled,
    onPathChange, onPrimaryChange, onRemove,
}: FolderRowProps) {
    const { t } = useTranslation()
    const isMobile = useIsMobile()
    const { options, isLoading } = useDirectoryListing(resolveFolderInput(folder.path, homeDir), homeDir)

    const suggestions = useMemo(() => {
        if (!folder.path.trim() && homeDir) {
            // 空输入时给 home 目录快捷项（工作区主目录通常从 home 开始输入）
            return [{ value: homeDir, label: homeDir }]
        }
        return options.map(opt => ({ value: opt.value, label: opt.label }))
    }, [folder.path, options, homeDir])

    return (
        <div style={isMobile
            ? { display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }
            : { display: 'flex', alignItems: 'center', gap: 8 }}
        >
            <Combobox
                // freeText：路径文本本身就是值，目录列表只作补全建议
                freeText
                aria-label={t('workspace.folders')}
                icon={<Folder size={16} strokeWidth={1.75} aria-hidden="true" />}
                value={folder.path}
                options={suggestions}
                onValueChange={onPathChange}
                placeholder={t('workspace.folderPathPlaceholder')}
                emptyMessage={t('workspace.noFolderSuggestions')}
                spellCheck={false}
                disabled={disabled}
                loading={isLoading}
                allowClear={false}
                style={{ flex: 1, width: isMobile ? '100%' : undefined }}
            />
            {/* 移动端窄屏一行放不下：Radio + 移除按钮单独一行，两端对齐 */}
            <div style={isMobile
                ? { display: 'flex', alignItems: 'center', justifyContent: 'space-between' }
                : { display: 'contents' }}
            >
                <Radio
                    checked={folder.primary}
                    onChange={onPrimaryChange}
                    disabled={disabled}
                    title={t('workspace.primary')}
                >
                    {t('workspace.primary')}
                </Radio>
                <Button
                    variant="ghost"
                    danger
                    size="sm"
                    disabled={disabled || !canRemove}
                    onClick={onRemove}
                    title={t('workspace.removeFolder')}
                    aria-label={t('workspace.removeFolder')}
                >
                    <MinusOutlined />
                </Button>
            </div>
        </div>
    )
}

export interface WorkspaceFormModalProps {
    open: boolean
    onClose: () => void
    /** 编辑模式传入工作区实体；缺省为新建 */
    workspace?: Workspace | null
    /** 新建成功回调（携带创建出的工作区实体，供调用方自动回填选中） */
    onCreated?: (workspace: Workspace) => void
}

/**
 * 工作区新建/编辑共用表单弹窗（端别自适应：PC 居中 Modal / 移动端底部 Drawer）
 *
 * - name：工作区名
 * - machine：所属机器（新建可选，编辑不可改——工作区 folders 是机器本地路径，换机器无意义）
 * - folders：≥1 项且恰一项 primary（validateWorkspaceFolders 把关，不通过禁用提交）
 */
export function WorkspaceFormModal({ open, onClose, workspace, onCreated }: WorkspaceFormModalProps) {
    const feedback = usePageFeedback()
    const { t } = useTranslation()
    const isEdit = !!workspace

    const { status: daemonStatus } = useDaemonStatus()
    const hostHomeDir = daemonStatus?.host?.homeDir

    const createMutation = useCreateWorkspace()
    const updateMutation = useUpdateWorkspace()
    const isPending = createMutation.isPending || updateMutation.isPending

    // 行 key 自增序号（组件实例内唯一即可；路径可编辑且可重复，不能当 key）
    const folderKeyRef = useRef(0)
    const nextFolderKey = useCallback(() => ++folderKeyRef.current, [])

    // 表单状态
    // 新建时默认随主目录派生；只有用户改名后才保存显式值。
    const [nameOverride, setNameOverride] = useState<string | null>(null)
    const [folders, setFolders] = useState<EditableFolder[]>([{ key: 0, path: '', primary: true }])

    // 打开时按模式初始化（编辑回填 / 新建重置）——仅在打开/切换编辑对象时执行，
    // 不追踪 machines 等数据变化（避免表单被后台 refetch 覆盖用户输入）。
    // 同时快照初始 folders（path+primary 联合键）：home 范围校验只查「用户改动过的
    // path」、folders 未变时 patch 不传——早于 daemon 前置校验创建的存量 home 外工作区
    // 才不会连纯改名都被锁死
    const initialFolderKeysRef = useRef<Set<string>>(new Set())
    const folderKey = (f: { path: string; primary: boolean }) => `${f.path.trim()}|${f.primary}`
    useEffect(() => {
        if (!open) return
        if (workspace) {
            setNameOverride(workspace.name)
            setFolders(workspace.folders.map(f => ({ ...f, key: nextFolderKey() })))
            initialFolderKeysRef.current = new Set(workspace.folders.map(folderKey))
        } else {
            setNameOverride(null)
            setFolders([{ key: nextFolderKey(), path: '', primary: true }])
            initialFolderKeysRef.current = new Set()
        }
    }, [open, workspace?.id, nextFolderKey])

    // 补全、校验及提交都解析同一份输入；保留用户正在键入的原文本。
    const resolvedFolders = useMemo(() => folders.map(({ path, primary }) => ({
        path: resolveFolderInput(path, hostHomeDir), primary,
    })), [folders, hostHomeDir])
    const primaryPath = resolvedFolders.find(f => f.primary)?.path ?? ''
    const name = nameOverride ?? (primaryPath ? basename(primaryPath) : '')
    const isPristine = !isEdit && nameOverride === null && folders.length === 1 && !primaryPath
    const nameError = name.trim() ? null : t('workspace.nameRequired')
    // folders 是否被改动（行级：path 或 primary 任一变化即算——path+primary 联合键）。
    // 存量工作区可能含 home 外 path（早于 daemon 前置校验创建），只拦新改动、放行未动的
    // 旧值——否则机器后来才上报 homeDir 时，纯改名也会被整体锁死且无绕过入口
    const foldersChanged = useMemo(
        () => {
            const initial = initialFolderKeysRef.current
            return initial.size !== folders.length
                || resolvedFolders.some(f => !initial.has(folderKey(f)))
        },
        [resolvedFolders],
    )
    const foldersError = useMemo(() => {
        const code = validateWorkspaceFolders(resolvedFolders)
        if (code) return t(FOLDERS_ERROR_I18N[code])
        // 仅提交新路径时才校验主目录边界；未动的存量工作区仍可改名。
        if (hostHomeDir && foldersChanged
            && resolvedFolders.some(f => !isPathWithinHomeDir(f.path, hostHomeDir))) {
            return t('workspace.folderOutsideHome', { homeDir: hostHomeDir })
        }
        return null
    }, [resolvedFolders, hostHomeDir, foldersChanged, t])
    const isValid = !nameError && !foldersError

    const handleAddFolder = useCallback(() => {
        setFolders(prev => [...prev, { key: nextFolderKey(), path: '', primary: false }])
    }, [nextFolderKey])

    const handleOk = async () => {
        if (!isValid || isPending) return
        try {
            if (isEdit && workspace) {
                await updateMutation.mutateAsync({
                    workspaceId: workspace.id,
                    // 未修改目录时不传，保留只改名称的能力。
                    patch: foldersChanged
                        ? { name: name.trim(), folders: resolvedFolders }
                        : { name: name.trim() },
                })
            } else {
                const created = await createMutation.mutateAsync({
                    name: name.trim(),
                    folders: resolvedFolders,
                })
                onCreated?.(created)
            }
            feedback.success(t('common.success'))
            onClose()
        } catch {
            feedback.error(t('common.error'))
        }
    }

    const nameField = (
        <Form.Item label={t('workspace.name')}>
            <Input
                aria-label={t('workspace.name')}
                value={name}
                onChange={(e) => setNameOverride(e.target.value)}
                placeholder={t('workspace.namePlaceholder')}
                disabled={isPending}
                autoFocus={isEdit}
            />
        </Form.Item>
    )
    // 从主目录开始；编辑已有工作区时保持原次序。
    const formBody = (
        <Form layout="vertical" requiredMark={false} style={{ marginTop: 16 }}>
            {isEdit && nameField}

            <Form.Item label={<><FolderOutlined style={{ marginRight: 4 }} />{t('workspace.folders')}</>}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {folders.map((folder, idx) => (
                        <FolderRow
                            key={folder.key}
                            homeDir={hostHomeDir}
                            folder={folder}
                            canRemove={folders.length > 1}
                            disabled={isPending}
                            onPathChange={(path) => setFolders(prev =>
                                prev.map((f, i) => (i === idx ? { ...f, path } : f))
                            )}
                            onPrimaryChange={() => setFolders(prev =>
                                prev.map((f, i) => ({ ...f, primary: i === idx }))
                            )}
                            onRemove={() => setFolders(prev =>
                                prev.filter((_, i) => i !== idx)
                            )}
                        />
                    ))}
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={handleAddFolder}
                        disabled={isPending}
                        style={{ alignSelf: 'flex-start' }}
                    >
                        <PlusOutlined /> {t('workspace.addFolder')}
                    </Button>
                </div>
            </Form.Item>

            {!isEdit && nameField}
            {!isPristine && (foldersError || nameError) && (
                <Alert
                    type="warning"
                    showIcon
                    icon={<HomeOutlined />}
                    title={foldersError ?? nameError}
                    style={{ marginBottom: 8 }}
                />
            )}
        </Form>
    )

    const title = isEdit ? t('workspace.edit') : t('workspace.create')
    const okText = isEdit ? t('common.save') : t('workspace.create')

    // 端别自适应（PC 居中 Dialog / 移动端底部 sheet）：开合/关闭否决/安全区由壳收口。
    // 提交中不许关：不翻转 open = 否决，移动端 sheet 沉降回原位（取代原 maskClosable={false}）
    return (
        <AdaptiveDialog
            open={open}
            onOpenChange={(next) => { if (!next && !isPending) onClose() }}
            title={title}
            width={520}
            body={formBody}
            footer={(
                <>
                    <Button variant="secondary" disabled={isPending} onClick={onClose}>
                        {t('common.cancel')}
                    </Button>
                    <Button variant="primary" disabled={!isValid} loading={isPending} onClick={handleOk}>
                        {okText}
                    </Button>
                </>
            )}
        />
    )
}
