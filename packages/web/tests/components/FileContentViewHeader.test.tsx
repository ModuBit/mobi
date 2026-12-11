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

import { describe, it, expect, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { render, cleanup, screen } from '@testing-library/react'
import FileContentViewHeader from '@/features/files/FileContentViewHeader'

afterEach(cleanup)

const props = {
    sessionId: 's',
    treeOpen: false,
    onTreeOpenChange: () => {},
    onTreeOpenFile: () => {},
}

describe('FileContentViewHeader 文件路径', () => {
    it.each([
        'README.md',
        '/Users/example/workspace/project/docs/design notes/inspector-architecture.html',
        'C:\\Users\\example\\workspace\\design notes\\inspector-architecture.html',
    ])('保留原路径的每一段和分隔符：%s', (filePath) => {
        const { container } = render(<FileContentViewHeader {...props} filePath={filePath} extraMenuItems={[]} />)
        expect(container.textContent).toBe(filePath)
    })

    it('路径可用键盘聚焦，更多与文件树入口保持独立', () => {
        render(<FileContentViewHeader {...props} filePath="a/b/readme.md" extraMenuItems={[{ key: 'x', label: 'X' }]} />)
        const path = screen.getByRole('group')
        expect(path.tabIndex).toBe(0)
        const buttons = screen.getAllByRole('button')
        expect(buttons).toHaveLength(2)
        expect(buttons.every((button) => !path.contains(button))).toBe(true)
    })
})
