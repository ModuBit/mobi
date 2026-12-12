/** 禁止重新引入 antd 的两种网页反馈，按导入来源追踪，避免误拦同名的业务或浏览器 API。 */
'use strict'

const feedbackNames = new Set(['message', 'notification'])
const directModule = /^antd\/(?:es\/|lib\/)?(?:message|notification)(?:\/|\.js$|$)/
const appModule = /^antd\/(?:es\/|lib\/)?app(?:\/index(?:\.js)?|\/|\.js|$)$/

function key(node, computed) {
  if (!computed && node.type === 'Identifier') return node.name
  if (node.type === 'Literal') return node.value
}

function moduleKind(name) {
  if (name === 'antd') return 'antd'
  if (typeof name === 'string' && appModule.test(name)) return 'appModule'
}

function propertyKind(base, name) {
  if (base === 'antd' && name === 'App') return 'app'
  if (base === 'appModule' && name === 'default') return 'app'
  if (base === 'app' && name === 'useApp') return 'useApp'
  if ((base === 'antd' || base === 'appApi') && feedbackNames.has(name)) return 'banned'
}

// 别名解析与违规报告用同一套解构路径；报告仍指向取出旧 API 的属性，而不是局部名。
function* walkBindings(pattern, base) {
  if (!pattern || !base) return
  if (pattern.type === 'AssignmentPattern') {
    yield* walkBindings(pattern.left, base)
  } else if (pattern.type === 'ObjectPattern') {
    for (const field of pattern.properties) {
      if (field.type === 'RestElement') {
        if (base === 'antd' || base === 'appApi') yield { violation: field }
        continue
      }
      const kind = propertyKind(base, key(field.key, field.computed))
      if (kind === 'banned') yield { violation: field }
      yield* walkBindings(field.value, kind)
    }
  } else if (pattern.type === 'Identifier') {
    yield { binding: pattern, kind: base }
  }
}

function boundKind(pattern, identifier, base) {
  for (const { binding, kind } of walkBindings(pattern, base)) {
    if (binding === identifier) return kind
  }
}

module.exports = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { migrate: 'antd message / notification 禁用；用页面操作反馈或既有的系统通知入口。' },
  },
  create(context) {
    const source = context.sourceCode
    const report = node => context.report({ node, messageId: 'migrate' })

    function resolve(node, seen = new Set()) {
      if (!node || seen.has(node)) return
      seen.add(node)
      switch (node.type) {
        case 'Identifier': {
          let scope = source.getScope(node)
          while (scope) {
            const binding = scope.set.get(node.name)
            if (!binding) { scope = scope.upper; continue }
            const def = binding.defs[0]
            if (def?.type === 'ImportBinding') {
              const kind = moduleKind(def.parent.source.value)
              if (def.node.type === 'ImportSpecifier') return propertyKind(kind, key(def.node.imported, false))
              if (def.node.type === 'ImportDefaultSpecifier' && kind === 'appModule') return 'app'
              return kind
            }
            if (def?.type === 'Variable') return boundKind(def.node.id, def.name, resolve(def.node.init, seen))
            return
          }
          return
        }
        case 'MemberExpression':
          return propertyKind(resolve(node.object, seen), key(node.property, node.computed))
        case 'CallExpression':
          if (node.callee.type === 'Identifier' && node.callee.name === 'require') return moduleKind(node.arguments[0]?.value)
          if (resolve(node.callee, seen) === 'useApp') return 'appApi'
          return
        case 'ImportExpression':
          return moduleKind(node.source.value)
        case 'AwaitExpression':
        case 'ChainExpression':
        case 'TSAsExpression':
        case 'TSNonNullExpression':
        case 'TSSatisfiesExpression':
          return resolve(node.argument ?? node.expression, seen)
      }
    }

    function checkBindings(pattern, base) {
      for (const { violation } of walkBindings(pattern, base)) {
        if (violation) report(violation)
      }
    }

    function checkImportExport(node) {
      if (directModule.test(node.source?.value ?? '')) report(node.source)
      if (node.source?.value !== 'antd') return
      for (const specifier of node.specifiers ?? []) {
        const original = specifier.imported ?? specifier.local
        if (original && feedbackNames.has(key(original, false))) report(specifier)
      }
    }

    return {
      ImportDeclaration: checkImportExport,
      ExportNamedDeclaration: checkImportExport,
      ExportAllDeclaration: checkImportExport,
      ImportExpression(node) { if (directModule.test(node.source.value ?? '')) report(node.source) },
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'require' && directModule.test(node.arguments[0]?.value ?? '')) report(node.arguments[0])
      },
      MemberExpression(node) { if (resolve(node) === 'banned') report(node) },
      VariableDeclarator(node) { checkBindings(node.id, resolve(node.init)) },
      AssignmentExpression(node) { checkBindings(node.left, resolve(node.right)) },
      SpreadElement(node) { if (['antd', 'appApi'].includes(resolve(node.argument))) report(node) },
    }
  },
}
