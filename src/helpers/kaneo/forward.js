/**
 * The two "send a Discord message to Kaneo" actions: post a message as a comment on a task, or
 * create a task from it. Both re-fetch the right-clicked message, copy its images into Kaneo
 * (Discord image links expire after about a day) and return the bot's private reply text.
 */

const { cleanContent } = require(`discord.js`);
const { KANEO_TEXT, formatForwardedMessage, taskWebUrl, resultReply } = require(`./format.js`);

/** @typedef {import('./format.js').ExtractedMessage} ExtractedMessage */
/** @typedef {import('./format.js').TaskMatch} TaskMatch */
/** @typedef {import('./format.js').ProjectMatch} ProjectMatch */
/**
 * @typedef {{ api: ReturnType<import('./api.js').createKaneoApi>, client: import('discord.js').Client, webUrl: string, fetchImpl?: typeof fetch }} ForwardDeps
 */
/** @typedef {{ kind: 'comment'|'task', id: string, ticket: string }} UndoTarget what a send created, so it can be taken back */
/** @typedef {{ reply: string, undo: ?UndoTarget }} SendResult the private reply, and what Undo would remove (null when nothing was created) */

/** Embed types Discord generates from links in a message; bot and webhook embeds are `rich` */
const LINK_PREVIEW_TYPES = new Set([`link`, `article`, `image`, `video`, `gifv`]);
/** At most this many users mentioned in embeds are looked up per send */
const MENTION_LOOKUP_MAX = 25;
const ANSI_CODE = /\u001b\[[0-9;]*m/g;
const USER_MENTION = /<@!?(\d{17,20})>/g;

/** A Discord "forwarded" message has no content of its own, so its first snapshot is used instead */
function sourceOf(message) {
    const snapshot = !message.content && message.messageSnapshots?.size ? message.messageSnapshots.values().next().value : null;
    return { source: snapshot ?? message, forwarded: Boolean(snapshot) };
}

/**
 * Discord's link previews repeat what the link points to and read as if the author wrote them;
 * the link itself is in the text, so only embeds a bot or webhook posted are kept
 */
function keptEmbeds(source) {
    return (source.embeds ?? []).filter((embed) => !LINK_PREVIEW_TYPES.has(embed.data?.type ?? embed.type));
}

/**
 * Reduce a Discord message to what gets forwarded. Embeds (e.g. transaction posts) become text, with
 * mentions written as names where the bot knows them (see lookUpEmbedMentions).
 * @param {import('discord.js').Message} message
 * @returns {ExtractedMessage}
 */
function extractMessage(message) {
    const { source, forwarded } = sourceOf(message);
    const embeds = keptEmbeds(source);

    const pieces = [];
    const body = source.cleanContent ?? source.content ?? ``;
    if (body.trim()) pieces.push(body);
    for (const embed of embeds) {
        const lines = embedLines(embed);
        // Discord resolves mentions in a message's own text, never in its embeds
        if (lines.length) pieces.push(cleanContent(lines.join(`\n`), message.channel));
    }

    const attachments = [...(source.attachments?.values() ?? [])].map((a) => ({ name: a.name, url: a.url, contentType: a.contentType ?? null, size: a.size ?? 0 }));
    // embed images are copied like attachments, or listed as not copied when their type is unknown
    for (const embed of embeds) {
        if (embed.image?.url) attachments.push(embedImage(embed.image.url));
    }

    return {
        authorDisplayName: message.member?.displayName ?? message.author?.displayName ?? message.author?.username ?? `Unknown`,
        authorUsername: message.author?.username ?? `unknown`,
        channelName: message.channel?.name ?? `unknown-channel`,
        createdAt: message.createdAt,
        // ```ansi blocks colour text with escape codes, which Kaneo shows as `[0;30m`
        text: pieces.join(`\n\n`).replace(ANSI_CODE, ``),
        attachments,
        jumpUrl: message.url,
        forwarded,
    };
}

/** An embed's text, top to bottom: author, title, description, fields, footer */
function embedLines(embed) {
    const lines = [];
    if (embed.author?.name) lines.push(embed.author.name);
    if (embed.title) lines.push(`**${embed.title}**`);
    if (embed.description) lines.push(embed.description);
    for (const field of embed.fields ?? []) {
        // bots fill a field name or value they want empty with a zero-width space
        const name = isBlank(field.name) ? `` : field.name;
        const value = isBlank(field.value) ? `` : field.value;
        if (name && value) lines.push(`**${name}:** ${value}`);
        else if (name) lines.push(`**${name}**`);
        else if (value) lines.push(value);
    }
    if (embed.footer?.text) lines.push(embed.footer.text);
    return lines;
}

function isBlank(text) {
    return !String(text ?? ``).replace(/[\s​]/g, ``);
}

/**
 * Look up the users mentioned in a message's embeds, so extractMessage can write their names.
 * Discord sends the users a message's own text mentions, but not those in its embeds. Each is one
 * REST lookup, not the gateway's rate-limited member request. Never throws.
 */
async function lookUpEmbedMentions(message) {
    const guild = message.channel?.guild;
    const users = message.channel?.client?.users;
    const ids = new Set();
    for (const embed of keptEmbeds(sourceOf(message).source)) {
        for (const [, id] of embedLines(embed).join(`\n`).matchAll(USER_MENTION)) ids.add(id);
    }

    const unknown = [...ids].filter((id) => !guild?.members.cache.has(id) && !users?.cache.has(id)).slice(0, MENTION_LOOKUP_MAX);
    await Promise.allSettled(unknown.map(async (id) => {
        try {
            await guild.members.fetch(id);
        } catch {
            // not in the server any more: their account name still beats a raw ID
            await users?.fetch(id);
        }
    }));
}

/** An embed image as an attachment; the type comes from the file extension, if it has one */
function embedImage(url) {
    let name = ``;
    try {
        name = decodeURIComponent(new URL(url).pathname.split(`/`).filter(Boolean).pop() ?? ``);
    } catch {
        name = ``;
    }
    name ||= `embed-image`;
    const extension = /\.(png|jpe?g|gif|webp)$/i.exec(name)?.[1].toLowerCase();
    const contentType = extension ? `image/${extension === `jpg` ? `jpeg` : extension}` : null;
    return { name, url, contentType, size: 0 };
}

/**
 * Fetch the right-clicked message again (a popup submit doesn't carry it)
 * @returns {Promise<?import('discord.js').Message>} null when the channel or message is gone or unreadable
 */
async function loadMessage(client, channelId, messageId) {
    let message;
    try {
        const channel = await client.channels.fetch(channelId);
        message = await channel.messages.fetch(messageId);
    } catch {
        return null;
    }
    await lookUpEmbedMentions(message);
    return message;
}

/**
 * Copy a message's images into Kaneo. Other attachments, and images that fail to copy, are listed
 * by name so the reply can say what didn't make it. Never throws.
 * @param {ReturnType<import('./api.js').createKaneoApi>} api
 * @param {string} taskId
 * @param {ExtractedMessage['attachments']} attachments
 * @param {'comment'|'description'} surface
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ images: { name: string, url: string }[], skipped: string[] }>}
 */
async function copyImages(api, taskId, attachments, surface, fetchImpl = globalThis.fetch) {
    const images = [];
    const skipped = [];

    for (const attachment of attachments) {
        if (!attachment.contentType?.startsWith(`image/`)) {
            skipped.push(attachment.name);
            continue;
        }
        try {
            const download = await fetchImpl(attachment.url);
            if (!download.ok) throw new Error(`Discord answered ${download.status}`);
            const bytes = Buffer.from(await download.arrayBuffer());
            const url = await api.uploadImage(taskId, { filename: attachment.name, contentType: attachment.contentType, bytes, surface });
            images.push({ name: attachment.name, url });
        } catch {
            skipped.push(attachment.name);
        }
    }

    return { images, skipped };
}

/**
 * Post the message as a comment on an existing task
 * @param {ForwardDeps} deps
 * @param {{ channelId: string, messageId: string, note: string, senderName: string, ticket: string }} request
 * @param {TaskMatch} match
 * @returns {Promise<SendResult>}
 */
async function sendToTask({ api, client, webUrl, fetchImpl }, request, { workspace, task }) {
    const message = await loadMessage(client, request.channelId, request.messageId);
    if (!message) return { reply: KANEO_TEXT.messageGone, undo: null };

    const extracted = extractMessage(message);
    const { images, skipped } = await copyImages(api, task.id, extracted.attachments, `comment`, fetchImpl);
    const { content, truncated } = formatForwardedMessage({ message: extracted, images, skipped, note: request.note, senderName: request.senderName });
    const comment = await api.createComment(task.id, content);

    const reply = resultReply({
        action: `add`,
        ticket: request.ticket,
        title: task.title,
        url: taskWebUrl(webUrl, { workspaceId: workspace.id, projectId: task.projectId, taskId: task.id }),
        workspaceName: workspace.name,
        skipped,
        truncated,
    });
    return { reply, undo: comment?.id ? { kind: `comment`, id: comment.id, ticket: request.ticket } : null };
}

/**
 * Create a task in the project's Planned backlog with the message as its description. Images can
 * only be uploaded to a task that exists, so they are added by rewriting the description after.
 * @param {ForwardDeps} deps
 * @param {{ channelId: string, messageId: string, note: string, senderName: string, title: string }} request
 * @param {ProjectMatch} match
 * @returns {Promise<SendResult>}
 */
async function sendAsNewTask({ api, client, webUrl, fetchImpl }, request, { workspace, project }) {
    const message = await loadMessage(client, request.channelId, request.messageId);
    if (!message) return { reply: KANEO_TEXT.messageGone, undo: null };

    const extracted = extractMessage(message);
    const block = { message: extracted, note: request.note, senderName: request.senderName };
    const first = formatForwardedMessage({ ...block, images: [], skipped: [] });
    const task = await api.createTask(project.id, { title: request.title, description: first.content });

    // the task exists from here on, so nothing below may throw: the reply has to say it was created
    let { images, skipped } = await copyImages(api, task.id, extracted.attachments, `description`, fetchImpl);
    let truncated = first.truncated;
    if (images.length || skipped.length) {
        const full = formatForwardedMessage({ ...block, images, skipped });
        try {
            await api.updateDescription(task.id, full.content);
            truncated = full.truncated;
        } catch {
            skipped = [...skipped, ...images.map((image) => image.name)];
        }
    }

    try {
        await api.addExternalLink(task.id, { url: extracted.jumpUrl, title: `Discord message from ${extracted.authorDisplayName}` });
    } catch {
        // the jump link is in the description too
    }

    const ticket = `${String(project.slug).toUpperCase()}-${task.number}`;
    const reply = resultReply({
        action: `new`,
        ticket,
        title: task.title ?? request.title,
        url: taskWebUrl(webUrl, { workspaceId: workspace.id, projectId: task.projectId ?? project.id, taskId: task.id }),
        workspaceName: workspace.name,
        skipped,
        truncated,
    });
    return { reply, undo: { kind: `task`, id: task.id, ticket } };
}

module.exports = { extractMessage, loadMessage, copyImages, sendToTask, sendAsNewTask };
