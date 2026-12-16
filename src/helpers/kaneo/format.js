/**
 * Text for the "send a Discord message to Kaneo" actions: input parsing, the forwarded block that
 * lands in Kaneo, task links and the bot's private replies. Pure functions, no I/O.
 */

/** @typedef {{ id: string, name: string, slug: string }} Workspace */
/** @typedef {{ id: string, name: string, slug: string }} KaneoProject */
/** @typedef {{ id: string, projectId: string, number: ?number, title: string, workspaceId?: string }} KaneoTask */
/** @typedef {{ workspace: Workspace, task: KaneoTask }} TaskMatch */
/** @typedef {{ workspace: Workspace, project: KaneoProject }} ProjectMatch */
/**
 * A Discord message reduced to what gets forwarded
 * @typedef {{
 *   authorDisplayName: string, authorUsername: string, channelName: string, createdAt: Date,
 *   text: string, attachments: { name: string, url: string, contentType: ?string, size: number }[], jumpUrl: string,
 *   forwarded?: boolean
 * }} ExtractedMessage forwarded: the text came from a Discord "forwarded" message, not from the author
 */

/** Kaneo caps comments at 10,000 characters; descriptions use the same cap */
const MAX_CONTENT = 10000;
const TITLE_MAX = 100;
const CUT_OFF_LINE = `> … (cut off, see the Discord message for the rest)`;

const KANEO_TEXT = {
    notConfigured: `Kaneo isn't configured on this bot.`,
    messageGone: `Couldn't load the original message. It may have been deleted.`,
    expired: `This choice expired. Right-click the message again.`,
    undoExpired: `Undo is only available for 15 minutes after sending.`,
};

/**
 * Normalize a typed ticket ID such as ` bot-1 ` to `BOT-1`
 * @param {string} input
 * @returns {?string} the ticket ID, or null when the input isn't one
 */
function parseTicketId(input) {
    const value = String(input ?? ``).trim().toUpperCase();
    return /^[A-Z0-9][A-Z0-9-]*-\d+$/.test(value) ? value : null;
}

/**
 * Normalize a typed project key such as ` bot ` to `BOT`
 * @param {string} input
 * @returns {?string} the project key, or null when the input isn't one
 */
function parseProjectKey(input) {
    const value = String(input ?? ``).trim().toUpperCase();
    return /^[A-Z0-9][A-Z0-9-]*$/.test(value) ? value : null;
}

/**
 * The pre-filled title for a new task: the message's first non-empty line, at most 100 characters
 * @param {string} text
 * @param {string} authorDisplayName used when the message has no text
 */
function defaultTitle(text, authorDisplayName) {
    const line = String(text ?? ``).split(`\n`).map((l) => l.trim()).find(Boolean);
    if (!line) return `Message from ${authorDisplayName}`;
    if (line.length <= TITLE_MAX) return line;

    // don't split a surrogate pair (emoji) in half
    let end = TITLE_MAX - 1;
    if (/[\uD800-\uDBFF]/.test(line[end - 1])) end--;
    return `${line.slice(0, end)}…`;
}

/**
 * The Markdown block that lands in Kaneo as a comment or task description
 * @param {{ message: ExtractedMessage, images: { name: string, url: string }[], skipped: string[], note: string, senderName: string }} options
 * @returns {{ content: string, truncated: boolean }}
 */
function formatForwardedMessage({ message, images, skipped, note, senderName }) {
    // a forwarded message's snapshot doesn't say who wrote it, so don't credit the forwarder with it
    const action = message.forwarded ? `forwarded a message in` : `in`;
    const header = `**${message.authorDisplayName}** (@${message.authorUsername}) ${action} #${message.channelName} · ${formatUtc(message.createdAt)}`;

    const tail = [];
    if (images.length) tail.push(images.map((image) => `![${image.name}](${image.url})`).join(`\n`));
    if (skipped.length) tail.push(`Not copied: ${skipped.join(`, `)}`);
    // everything is posted as the bot's Kaneo account, so always say which admin sent it
    tail.push(note?.trim() ? `Note from ${senderName}: ${note.trim()}` : `Sent from Discord by ${senderName}`);
    tail.push(`[Jump to message](${message.jumpUrl})`);

    const build = (quote) => [header, quote, ...tail].join(`\n\n`);

    if (!message.text?.trim()) return { content: build(`> *(no text)*`), truncated: false };

    const quote = quoteLines(message.text);
    const full = build(quote);
    if (full.length <= MAX_CONTENT) return { content: full, truncated: false };

    // the cut quote is followed by `\n` and the cut-off line
    const budget = MAX_CONTENT - build(CUT_OFF_LINE).length - 1;
    const kept = budget > 0 ? quote.slice(0, budget).trimEnd() : ``;
    return { content: build(kept ? `${kept}\n${CUT_OFF_LINE}` : CUT_OFF_LINE), truncated: true };
}

/**
 * Link to a task in the Kaneo web app, in the form Kaneo's own Discord integration uses
 * @param {string} webUrl
 * @param {{ workspaceId: string, projectId: string, taskId: string }} ids
 */
function taskWebUrl(webUrl, { workspaceId, projectId, taskId }) {
    const base = webUrl.replace(/\/+$/, ``);
    return `${base}/dashboard/workspace/${encodeURIComponent(workspaceId)}/project/${encodeURIComponent(projectId)}/task/${encodeURIComponent(taskId)}`;
}

/**
 * The private reply after a successful send
 * @param {{ action: 'add'|'new', ticket: string, title: string, url: string, workspaceName: string, skipped: string[], truncated: boolean }} result
 */
function resultReply({ action, ticket, title, url, workspaceName, skipped, truncated }) {
    const link = `[${ticket} · ${title}](<${url}>)`;
    const lines = [action === `add` ? `Added to ${link} in ${workspaceName}.` : `Created ${link} in ${workspaceName} under Planned.`];
    if (skipped.length) lines.push(`Not copied: ${skipped.join(`, `)}`);
    if (truncated) lines.push(`The message was cut off at 10,000 characters.`);
    return lines.join(`\n`);
}

/** `2026-12-02 13:34 UTC` */
function formatUtc(date) {
    const iso = new Date(date).toISOString();
    return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

/** Prefix every line with `> `; blank lines become a bare `>` */
function quoteLines(text) {
    return text.replace(/\r\n/g, `\n`).split(`\n`).map((line) => (line.length ? `> ${line}` : `>`)).join(`\n`);
}

module.exports = {
    MAX_CONTENT,
    KANEO_TEXT,
    parseTicketId,
    parseProjectKey,
    defaultTitle,
    formatForwardedMessage,
    taskWebUrl,
    resultReply,
};
