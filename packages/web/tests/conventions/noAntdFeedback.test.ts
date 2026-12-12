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

import { createRequire } from 'node:module'
import { Linter } from 'eslint'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const config = [{
    plugins: { mobi: require('../../../../tools/eslint-rules') },
    rules: { 'mobi/no-antd-feedback': 'error' as const },
}]
const verify = (code: string) => new Linter().verify(code, config).map(entry => entry.ruleId)

describe('浏览器内旧反馈门禁', () => {
    it.each([
        'import { message as toast } from "antd"',
        'import typeOfMessage from "antd/es/message/interface"',
        'export { notification as toast } from "antd"',
        'import * as ant from "antd"; ant["notification"].open({})',
        'import { App as DesignApp } from "antd"; const { message: toast } = DesignApp.useApp()',
        'import * as ant from "antd"; const { App: DesignApp } = ant; const { useApp: hook } = DesignApp; const api = hook(); api["notification"]',
        'import { App } from "antd"; let toast; ({ message: toast } = App.useApp());',
        'const { default: DesignApp } = await import("antd/es/app"); DesignApp.useApp().message;',
        'import * as appModule from "antd/lib/app/index.js"; appModule.default.useApp()["notification"];',
        'const { default: DesignApp } = require("antd/lib/app/index"); DesignApp.useApp().notification;',
        'import DesignApp from "antd/es/app"; DesignApp.useApp().message;',
    ])('拦截 %s', code => {
        expect(verify(code)).toEqual(['mobi/no-antd-feedback'])
    })

    it('不拦截其它 Ant Design API、同名本地变量或系统通知', () => {
        expect(verify(`
            import { App as DesignApp, Input } from 'antd';
            const api = DesignApp.useApp();
            const { modal } = api;
            const { default: DeepApp } = await import('antd/es/app');
            const deepModal = DeepApp.useApp().modal;
            function receive(api) { return api.notification; }
            navigator.serviceWorker.ready.then(worker => worker.showNotification('标题'));
            Notification.requestPermission();
        `)).toEqual([])
    })
})
