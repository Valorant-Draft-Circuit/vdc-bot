/**
 * Undo for the "send a Discord message to Kaneo" actions. Everything is posted as the bot's Kaneo
 * account, and Kaneo only lets a comment's author delete it, so people can't remove a wrong forward
 * themselves. The bot's private reply carries an Undo button instead, for as long as the choice
 * store keeps it (15 minutes, or until the bot restarts).
 */

const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require(`discord.js`);

const { KaneoError } = require(`./api.js`);
const { savePending } = require(`./choice.js`);

/** @typedef {import('./forward.js').SendResult} SendResult */
/** @typedef {import('./forward.js').UndoTarget} UndoTarget */

/**
 * The reply after a send, with an Undo button when the send created something
 * @param {SendResult} result
 * @param {number} [now]
 * @returns {{ content: string, components: ActionRowBuilder[] }}
 */
function replyWithUndo({ reply, undo }, now = Date.now()) {
    if (!undo) return { content: reply, components: [] };
    return { content: reply, components: [undoRow(savePending({ undo }, now))] };
}

/**
 * Custom ID `kaneo_undo-<id>`, which interactionCreate routes to the `kaneoManager` button with `undo-<id>`
 * @param {string} pendingId
 */
function undoRow(pendingId) {
    return new ActionRowBuilder().addComponents(new ButtonBuilder()
        .setCustomId(`kaneo_undo-${pendingId}`)
        .setLabel(`Undo`)
        .setStyle(ButtonStyle.Secondary));
}

/**
 * Take back what a send created. A new task is only deleted while nobody but the bot has done
 * anything to it, since deleting it would also delete their comments and changes.
 * @param {ReturnType<import('./api.js').createKaneoApi>} api
 * @param {UndoTarget} undo
 * @returns {Promise<string>} the private reply
 * @throws {unknown} Kaneo errors other than "not found"
 */
async function undoSend(api, { kind, id, ticket }) {
    try {
        if (kind === `comment`) {
            await api.deleteComment(id);
            return `Undone: removed the comment from ${ticket}.`;
        }

        // the oldest row is the bot creating the task (its type differs between Kaneo versions)
        const activity = [...await api.listActivity(id)].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
        const creator = activity[0]?.userId;
        if (activity.some((row) => row.userId !== creator)) return `Someone has already worked on ${ticket} in Kaneo, so it wasn't deleted.`;

        await api.deleteTask(id);
        return `Undone: deleted ${ticket}.`;
    } catch (error) {
        if (!(error instanceof KaneoError && error.status === 404)) throw error;
        return kind === `comment` ? `The comment on ${ticket} was already removed.` : `${ticket} was already deleted.`;
    }
}

module.exports = { replyWithUndo, undoRow, undoSend };
