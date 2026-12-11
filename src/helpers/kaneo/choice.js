/**
 * When a ticket ID or project key exists in more than one Kaneo workspace, the bot asks which one
 * with a button per workspace. The send waits here, in memory, until a button is clicked; it is
 * dropped after 15 minutes or when the bot restarts. Undo offers (see undo.js) wait here the same way.
 */

const crypto = require(`crypto`);
const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require(`discord.js`);

const PENDING_TTL_MS = 15 * 60 * 1000;

/** @type {Map<string, { entry: object, savedAt: number }>} */
const pending = new Map();

/**
 * @param {{ action: 'add'|'new', request: object, matches: object[] }} entry
 * @param {number} [now]
 * @returns {string} 12 hex characters, safe in a button custom ID
 */
function savePending(entry, now = Date.now()) {
    for (const [id, item] of pending) {
        if (now - item.savedAt > PENDING_TTL_MS) pending.delete(id);
    }

    let id;
    do id = crypto.randomBytes(6).toString(`hex`);
    while (pending.has(id));

    pending.set(id, { entry, savedAt: now });
    return id;
}

/**
 * Take a waiting send out of the store
 * @param {string} id
 * @param {number} [now]
 * @returns {?{ action: 'add'|'new', request: object, matches: object[] }} null when unknown or expired
 */
function takePending(id, now = Date.now()) {
    const item = pending.get(id);
    if (!item) return null;
    pending.delete(id);
    return now - item.savedAt > PENDING_TTL_MS ? null : item.entry;
}

/** @param {string} label the ticket ID or project key the person typed */
function choicePrompt(label) {
    return `**${label}** is in more than one workspace. Which one?`;
}

/**
 * One button per workspace, five per row. Custom IDs are `kaneo_pick-<id>-<index>`, which
 * interactionCreate routes to the `kaneoManager` button with `pick-<id>-<index>`.
 * @param {string} pendingId
 * @param {{ workspace: { name: string } }[]} matches
 */
function choiceRows(pendingId, matches) {
    const rows = [];
    matches.slice(0, 25).forEach((match, index) => {
        if (index % 5 === 0) rows.push(new ActionRowBuilder());
        rows[rows.length - 1].addComponents(new ButtonBuilder()
            .setCustomId(`kaneo_pick-${pendingId}-${index}`)
            .setLabel(match.workspace.name.slice(0, 80))
            .setStyle(ButtonStyle.Secondary));
    });
    return rows;
}

module.exports = { PENDING_TTL_MS, savePending, takePending, choicePrompt, choiceRows };
