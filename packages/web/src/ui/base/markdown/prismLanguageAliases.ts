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
 * 上游语法函数的 displayName 和 aliases，省略「名字等于加载键且无别名」的行。
 * 浏览器不必为查别名加载语法。更新依赖后，从 packages/web 执行下面的命令重新生成表体：
 *
 * bun -e '
 * import loaders from "react-syntax-highlighter/dist/esm/async-languages/prism";
 * for (const [key, load] of Object.entries(loaders)) await load((_, { displayName, aliases }) => {
 *     if (displayName !== key || aliases.length) {
 *         const names = [displayName, ...aliases].map(n => `\x27${n}\x27`).join(", ");
 *         console.log(`    ${key}: [${names}],`);
 *     }
 * });'
 */
export const PRISM_LANGUAGE_NAMES_BY_LOADER: Readonly<Record<string, readonly string[]>> = {
    antlr4: ['antlr4', 'g4'],
    arduino: ['arduino', 'ino'],
    armasm: ['armasm', 'arm-asm'],
    arturo: ['arturo', 'art'],
    asciidoc: ['asciidoc', 'adoc'],
    avisynth: ['avisynth', 'avs'],
    avroIdl: ['avro-idl', 'avdl'],
    awk: ['awk', 'gawk'],
    bash: ['bash', 'sh', 'shell'],
    bbcode: ['bbcode', 'shortcode'],
    bnf: ['bnf', 'rbnf'],
    bsl: ['bsl', 'oscript'],
    cfscript: ['cfscript', 'cfc'],
    cilkc: ['cilkc', 'cilk-c'],
    cilkcpp: ['cilkcpp', 'cilk', 'cilk-cpp'],
    coffeescript: ['coffeescript', 'coffee'],
    concurnas: ['concurnas', 'conc'],
    csharp: ['csharp', 'cs', 'dotnet'],
    cshtml: ['cshtml', 'razor'],
    cssExtras: ['css-extras'],
    django: ['django', 'jinja2'],
    dnsZoneFile: ['dns-zone-file', 'dns-zone'],
    docker: ['docker', 'dockerfile'],
    dot: ['dot', 'gv'],
    ejs: ['ejs', 'eta'],
    excelFormula: ['excel-formula', 'xls', 'xlsx'],
    falselang: ['false'],
    firestoreSecurityRules: ['firestore-security-rules'],
    gettext: ['gettext', 'po'],
    gml: ['gml', 'gamemakerlanguage'],
    gn: ['gn', 'gni'],
    goModule: ['go-module', 'go-mod'],
    handlebars: ['handlebars', 'hbs', 'mustache'],
    haskell: ['haskell', 'hs'],
    icuMessageFormat: ['icu-message-format'],
    idris: ['idris', 'idr'],
    ignore: ['ignore', 'gitignore', 'hgignore', 'npmignore'],
    javascript: ['javascript', 'js'],
    jsExtras: ['js-extras'],
    jsTemplates: ['js-templates'],
    json: ['json', 'webmanifest'],
    kotlin: ['kotlin', 'kt', 'kts'],
    kumir: ['kumir', 'kum'],
    latex: ['latex', 'context', 'tex'],
    lilypond: ['lilypond', 'ly'],
    linkerScript: ['linker-script', 'ld'],
    lisp: ['lisp', 'elisp', 'emacs', 'emacs-lisp'],
    markdown: ['markdown', 'md'],
    markupTemplating: ['markup-templating'],
    markup: ['markup', 'atom', 'html', 'mathml', 'rss', 'ssml', 'svg', 'xml'],
    moonscript: ['moonscript', 'moon'],
    n4js: ['n4js', 'n4jsd'],
    nand2tetrisHdl: ['nand2tetris-hdl'],
    naniscript: ['naniscript', 'nani'],
    objectivec: ['objectivec', 'objc'],
    openqasm: ['openqasm', 'qasm'],
    pascal: ['pascal', 'objectpascal'],
    pcaxis: ['pcaxis', 'px'],
    peoplecode: ['peoplecode', 'pcode'],
    phpExtras: ['php-extras'],
    plantUml: ['plant-uml', 'plantuml'],
    powerquery: ['powerquery', 'mscript', 'pq'],
    purebasic: ['purebasic', 'pbfasm'],
    purescript: ['purescript', 'purs'],
    python: ['python', 'py'],
    qsharp: ['qsharp', 'qs'],
    racket: ['racket', 'rkt'],
    renpy: ['renpy', 'rpy'],
    rescript: ['rescript', 'res'],
    robotframework: ['robotframework', 'robot'],
    ruby: ['ruby', 'rb'],
    shellSession: ['shell-session', 'sh-session', 'shellsession'],
    sml: ['sml', 'smlnj'],
    solidity: ['solidity', 'sol'],
    solutionFile: ['solution-file', 'sln'],
    sparql: ['sparql', 'rq'],
    splunkSpl: ['splunk-spl'],
    supercollider: ['supercollider', 'sclang'],
    t4Cs: ['t4-cs', 't4'],
    t4Templating: ['t4-templating'],
    t4Vb: ['t4-vb'],
    tremor: ['tremor', 'trickle', 'troy'],
    turtle: ['turtle', 'trig'],
    typescript: ['typescript', 'ts'],
    typoscript: ['typoscript', 'tsconfig'],
    unrealscript: ['unrealscript', 'uc', 'uscript'],
    uri: ['uri', 'url'],
    visualBasic: ['visual-basic', 'vb', 'vba'],
    webIdl: ['web-idl', 'webidl'],
    wolfram: ['wolfram', 'mathematica', 'nb', 'wl'],
    xeora: ['xeora', 'xeoracube'],
    xmlDoc: ['xml-doc'],
    yaml: ['yaml', 'yml'],
}
