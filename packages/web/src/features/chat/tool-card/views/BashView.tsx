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

import { useMemo, type CSSProperties } from 'react'
import { theme as antTheme } from 'antd'
import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import type { ToolViewProps } from './types'
import { asString, isObject } from '@mobi/shared'
import { readLocalShellStreams } from '@mobi/shared/messages'
import { getInputStringAny } from '@/core/lib/toolInputUtils'
import { ansiToHtml } from '@/core/lib/ansiUtils'
import { placeholderForState } from '@/domain/tool/resultText'
import { extractTextFromResult } from '@/domain/tool/resultText'
import { ToolViewPanel } from './ToolViewPanel'

hljs.registerLanguage('bash', bash)

const { useToken } = antTheme

function isErrorResult(result: unknown): boolean {
    if (!isObject(result)) return false
    if (result.is_error === true) return true
    if (typeof result.exit_code === 'number' && result.exit_code !== 0) return true
    if (result.error !== undefined && result.error !== null) return true
    return false
}

const outputStyle = (isError: boolean, token: ReturnType<typeof useToken>['token']): CSSProperties => ({
    padding: '4px 10px',
    fontFamily: 'var(--font-mono)',
    fontSize: 12,
    lineHeight: 1.5,
    color: isError ? token.colorError : token.colorText,
    background: isError ? token.colorErrorBg : 'transparent',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
})

/** Bash 工具视图 */
export function BashView(props: ToolViewProps) {
    const { token } = useToken()
    const { input, result, state } = props.block.tool

    const command = typeof input === 'string' ? input : getInputStringAny(input, ['command', 'cmd'])
    const isFinished = state === 'completed' || state === 'error'
    const isError = isFinished && (isErrorResult(result) || state === 'error')
    const sections = useMemo(() => {
        if (!isFinished) return []
        const streams = readLocalShellStreams(result)
        const entries = streams && isObject(result)
            ? ([['stdout', streams.stdout], ['stderr', streams.stderr], ['diagnostic', asString(result.diagnostic)]] as const)
            : ([['output', extractTextFromResult(result)]] as const)
        return entries.flatMap(([key, text]) => text ? [{ key, html: ansiToHtml(text) }] : [])
    }, [isFinished, result])

    const highlighted = useMemo(() => {
        if (!command) return ''
        try {
            return hljs.highlight(command, { language: 'bash' }).value
        } catch {
            return command
        }
    }, [command])

    const headerText = command || props.block.tool.description

    return (
        <ToolViewPanel
            header={headerText && (
                <>
                    <span style={{ color: token.colorPrimary }}>$ </span>
                    {command
                        ? <span dangerouslySetInnerHTML={{ __html: highlighted }} />
                        : headerText
                    }
                </>
            )}
        >
            {sections.length ? (
                <div style={outputStyle(isError, token)}>
                    {sections.map(({ key, html }) => (
                        <div key={key} dangerouslySetInnerHTML={{ __html: html }} />
                    ))}
                </div>
            ) : (
                <div style={{ padding: '6px 10px', fontSize: 12, color: token.colorTextTertiary }}>
                    {placeholderForState(state)}
                </div>
            )}
        </ToolViewPanel>
    )
}
