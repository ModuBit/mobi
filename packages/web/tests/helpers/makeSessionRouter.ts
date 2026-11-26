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

import { createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router'

/** 带真实路由参数与历史记录的最小会话路由，单测无须挂载应用页面。 */
export function makeSessionRouter() {
    const root = createRootRoute()
    const home = createRoute({ getParentRoute: () => root, path: '/' })
    const session = createRoute({ getParentRoute: () => root, path: 'sessions/$sessionId' })
    return createRouter({ routeTree: root.addChildren([home, session]), history: createMemoryHistory() })
}
