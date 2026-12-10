"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
var __generator = (this && this.__generator) || function (thisArg, body) {
    var _ = { label: 0, sent: function() { if (t[0] & 1) throw t[1]; return t[1]; }, trys: [], ops: [] }, f, y, t, g = Object.create((typeof Iterator === "function" ? Iterator : Object).prototype);
    return g.next = verb(0), g["throw"] = verb(1), g["return"] = verb(2), typeof Symbol === "function" && (g[Symbol.iterator] = function() { return this; }), g;
    function verb(n) { return function (v) { return step([n, v]); }; }
    function step(op) {
        if (f) throw new TypeError("Generator is already executing.");
        while (g && (g = 0, op[0] && (_ = 0)), _) try {
            if (f = 1, y && (t = op[0] & 2 ? y["return"] : op[0] ? y["throw"] || ((t = y["return"]) && t.call(y), 0) : y.next) && !(t = t.call(y, op[1])).done) return t;
            if (y = 0, t) op = [op[0] & 2, t.value];
            switch (op[0]) {
                case 0: case 1: t = op; break;
                case 4: _.label++; return { value: op[1], done: false };
                case 5: _.label++; y = op[1]; op = [0]; continue;
                case 7: op = _.ops.pop(); _.trys.pop(); continue;
                default:
                    if (!(t = _.trys, t = t.length > 0 && t[t.length - 1]) && (op[0] === 6 || op[0] === 2)) { _ = 0; continue; }
                    if (op[0] === 3 && (!t || (op[1] > t[0] && op[1] < t[3]))) { _.label = op[1]; break; }
                    if (op[0] === 6 && _.label < t[1]) { _.label = t[1]; t = op; break; }
                    if (t && _.label < t[2]) { _.label = t[2]; _.ops.push(op); break; }
                    if (t[2]) _.ops.pop();
                    _.trys.pop(); continue;
            }
            op = body.call(thisArg, _);
        } catch (e) { op = [6, e]; y = 0; } finally { f = t = 0; }
        if (op[0] & 5) throw op[1]; return { value: op[0] ? op[1] : void 0, done: true };
    }
};
var __spreadArray = (this && this.__spreadArray) || function (to, from, pack) {
    if (pack || arguments.length === 2) for (var i = 0, l = from.length, ar; i < l; i++) {
        if (ar || !(i in from)) {
            if (!ar) ar = Array.prototype.slice.call(from, 0, i);
            ar[i] = from[i];
        }
    }
    return to.concat(ar || Array.prototype.slice.call(from));
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.register = void 0;
var claude_code_1 = require("claude-code");
// 面板 id 与插件名一致，状态契约里也用它作键。
var PANE = 'prompt-anchors';
// 每条输入在状态里最多保留的字符数，避免长文本把状态撑大。
var MAX_TEXT = 600;
// 补历史时最多回读的消息条数。
var HISTORY_LIMIT = 500;
// 会话内共享的输入列表；shape 变了就会丢弃旧版本存下的值。
// 注意：plugin/key 必须写字面量，校验器通过扫描源码来确认状态契约。
var entries = (0, claude_code_1.atom)({ plugin: 'prompt-anchors', key: 'entries' }, [], {
    shape: 'entries-1',
});
/** 把多行输入压成单行，并按面板宽度截断。 */
function oneLine(text, width) {
    var flat = text.replace(/\s+/g, ' ').trim();
    if (flat.length <= width)
        return flat;
    return "".concat(flat.slice(0, Math.max(1, width - 1)), "\u2026");
}
/** 历史消息不携带来源，只能按常见注入前缀做启发式过滤。 */
function looksInjected(text) {
    var head = text.trimStart();
    return [
        '<system-reminder>',
        '<local-command',
        '<command-name>',
        '<command-message>',
        '<command-args>',
        'Caveat: The messages below were generated',
        'This session is being continued from a previous conversation',
    ].some(function (marker) { return head.startsWith(marker); });
}
/** 取出消息所有文本块拼成的正文。 */
function textOf(content) {
    var parts = [];
    for (var _i = 0, content_1 = content; _i < content_1.length; _i++) {
        var block = content_1[_i];
        if (block.type === 'text' && typeof block.text === 'string')
            parts.push(block.text);
    }
    return parts.join('\n').trim();
}
/** 合并两份列表，按 id 去重；seeded 在前，保持时间顺序。 */
function mergeEntries(seeded, current) {
    var byId = new Map();
    for (var _i = 0, seeded_1 = seeded; _i < seeded_1.length; _i++) {
        var entry = seeded_1[_i];
        byId.set(entry.id, entry);
    }
    for (var _a = 0, current_1 = current; _a < current_1.length; _a++) {
        var entry = current_1[_a];
        if (!byId.has(entry.id))
            byId.set(entry.id, entry);
    }
    return __spreadArray([], byId.values(), true);
}
var register = function (on) {
    // 会话启动：注册 /inputs，补全历史，并在交互式会话里尝试打开侧栏。
    on('session.start', function ($, e, next) { return __awaiter(void 0, void 0, void 0, function () {
        var history, seeded_2;
        return __generator(this, function (_a) {
            switch (_a.label) {
                case 0:
                    if (!e.isInteractive) return [3 /*break*/, 2];
                    return [4 /*yield*/, $.command.register({
                            name: 'prompt-history',
                            description: '显示本会话的输入历史，点击跳转到对应位置',
                        })];
                case 1:
                    _a.sent();
                    _a.label = 2;
                case 2: return [4 /*yield*/, $.session.messages({ last: HISTORY_LIMIT })];
                case 3:
                    history = _a.sent();
                    if (!Array.isArray(history)) return [3 /*break*/, 5];
                    seeded_2 = history
                        .filter(function (message) {
                        var _a;
                        return message.role === 'user' &&
                            !((_a = message.toolResults) === null || _a === void 0 ? void 0 : _a.length) &&
                            message.uuid !== undefined &&
                            message.text.trim() !== '' &&
                            !looksInjected(message.text);
                    })
                        .map(function (message) { return ({
                        id: message.uuid,
                        text: message.text.slice(0, MAX_TEXT),
                    }); });
                    if (!(seeded_2.length > 0)) return [3 /*break*/, 5];
                    return [4 /*yield*/, (0, claude_code_1.update)($, entries, function (current) { return mergeEntries(seeded_2, current); })];
                case 4:
                    _a.sent();
                    _a.label = 5;
                case 5:
                    if (!e.isInteractive) return [3 /*break*/, 7];
                    // 未主动打开过的 pane 只有终端足够宽才会停靠；窄屏用 /prompt-history 打开。
                    return [4 /*yield*/, $.ui.open({ id: PANE, title: '输入历史', columns: 24 })];
                case 6:
                    // 未主动打开过的 pane 只有终端足够宽才会停靠；窄屏用 /prompt-history 打开。
                    _a.sent();
                    _a.label = 7;
                case 7: return [2 /*return*/, next(e)];
            }
        });
    }); });
    // 记录你自己敲入的每条 prompt（过滤任务通知、其他 agent、插件消息等）。
    on('session.append', function ($, e, next) { return __awaiter(void 0, void 0, void 0, function () {
        var fromPerson, text, entry_1;
        return __generator(this, function (_a) {
            switch (_a.label) {
                case 0:
                    fromPerson = e.origin.kind === 'composer' || e.origin.kind === 'bridge';
                    if (!(e.door === 'prompt' &&
                        e.agentId === undefined &&
                        e.message.type === 'user' &&
                        !e.message.isMeta &&
                        fromPerson)) return [3 /*break*/, 2];
                    text = textOf(e.message.content);
                    if (!(text !== '')) return [3 /*break*/, 2];
                    entry_1 = { id: e.uuid, text: text.slice(0, MAX_TEXT) };
                    return [4 /*yield*/, (0, claude_code_1.update)($, entries, function (current) {
                            return current.some(function (one) { return one.id === entry_1.id; }) ? current : __spreadArray(__spreadArray([], current, true), [entry_1], false);
                        })];
                case 1:
                    _a.sent();
                    _a.label = 2;
                case 2: return [2 /*return*/, next(e)];
            }
        });
    }); }).catch(function ($, e, next) { return next(e); });
    // /prompt-history：主动打开面板（主动打开不受未请求 pane 的宽度限制）。
    on('command.run', { command: 'prompt-history' }, function ($) { return __awaiter(void 0, void 0, void 0, function () {
        return __generator(this, function (_a) {
            switch (_a.label) {
                case 0: return [4 /*yield*/, $.ui.open({ id: PANE, title: '输入历史', columns: 24 })];
                case 1:
                    _a.sent();
                    return [2 /*return*/, { text: '输入历史面板已打开：点击横杠跳转，鼠标悬停查看内容。' }];
            }
        });
    }); });
    // 面板内容：右侧窄栏，每条输入画成一条横杠；悬停时浮出完整内容。
    on('ui.render', { component: 'Pane', requestId: PANE }, function ($, e) { return __awaiter(void 0, void 0, void 0, function () {
        var _a, Box, Text, Button, list, bodyColumns, bar, offset, bodyRows, rows;
        var _b, _c, _d, _e, _f;
        return __generator(this, function (_g) {
            switch (_g.label) {
                case 0:
                    _a = $.ui.resolve(e), Box = _a.Box, Text = _a.Text, Button = _a.Button;
                    return [4 /*yield*/, (0, claude_code_1.read)($, entries)];
                case 1:
                    list = _g.sent();
                    bodyColumns = Math.max(8, (_b = e.props.bodyColumns) !== null && _b !== void 0 ? _b : 24);
                    bar = '━'.repeat(Math.max(4, bodyColumns - 4));
                    offset = (_d = (_c = e.props.scroll) === null || _c === void 0 ? void 0 : _c.offset) !== null && _d !== void 0 ? _d : 0;
                    bodyRows = (_f = (_e = e.props.scroll) === null || _e === void 0 ? void 0 : _e.bodyRows) !== null && _f !== void 0 ? _f : 24;
                    rows = list.map(function (entry, index) { return ({ entry: entry, index: index }); }).reverse();
                    return [2 /*return*/, (<Box flexDirection="column">
        {rows.length === 0 && <Text dimColor>还没有输入。</Text>}
        {rows.map(function (_a, rowIndex) {
                                var entry = _a.entry, index = _a.index;
                                // 屏幕下半部分的条目，预览卡向上展开，避免被面板底部裁掉。
                                var above = rowIndex - offset > bodyRows / 2;
                                return (<Box key={"row:".concat(entry.id)} flexDirection="column">
              <Button key={entry.id} plain onPress={function () {
                                        void $.ui
                                            .scroll({ to: { requestId: entry.id }, block: 'center' })
                                            .then(function (result) {
                                            if (result.deny) {
                                                void $.ui.toast("\u65E0\u6CD5\u8DF3\u8F6C\uFF1A".concat(result.deny));
                                                void $.ui.log("prompt-anchors: \u65E0\u6CD5\u8DF3\u8F6C\uFF1A".concat(result.deny));
                                            }
                                        })
                                            .catch(function () { });
                                    }}>
                <Text dimColor>{"".concat(String(index + 1).padStart(3, ' '), " ")}</Text>
                <Text dimColor>{bar}</Text>
              </Button>
              <Box position="absolute" left={0} {...(above ? { bottom: 1 } : { top: 1 })} display="none" hover={{ display: 'flex' }}>
                <Box borderStyle="round" paddingX={1} flexDirection="column" width={bodyColumns}>
                  <Text dimColor>{"#".concat(index + 1)}</Text>
                  <Text maxLines={6}>{oneLine(entry.text, 400)}</Text>
                </Box>
              </Box>
            </Box>);
                            })}
      </Box>)];
            }
        });
    }); });
};
exports.register = register;
