const { ButtonInteraction } = require(`discord.js`);

const { getKaneo, describeKaneoError } = require(`../../helpers/kaneo/api`);
const { savePending, takePending } = require(`../../helpers/kaneo/choice`);
const { sendToTask, sendAsNewTask } = require(`../../helpers/kaneo/forward`);
const { KANEO_TEXT } = require(`../../helpers/kaneo/format`);
const { replyWithUndo, undoRow, undoSend } = require(`../../helpers/kaneo/undo`);

module.exports = {

    /**
     * Buttons on the bot's private replies to the Kaneo right-click actions: `pick-<id>-<index>` for
     * the workspace buttons shown when a ticket ID or project key exists in more than one workspace,
     * `undo-<id>` for Undo after a send
     */
    id: `kaneoManager`,

    async execute(/** @type ButtonInteraction */ interaction, args = ``) {
        const [action, pendingId, index] = args.split(`-`);
        if (action === `pick`) return pick(interaction, pendingId, index);
        if (action === `undo`) return undo(interaction, pendingId);
    }
};

async function pick(/** @type ButtonInteraction */ interaction, pendingId, index) {
    // swap the buttons out right away so a second click can't send twice
    await interaction.update({ content: `Sending to Kaneo…`, components: [] });

    const entry = takePending(pendingId);
    const match = entry?.matches?.[Number(index)];
    if (!match) return await interaction.editReply({ content: KANEO_TEXT.expired });

    const kaneo = getKaneo();
    if (!kaneo) return await interaction.editReply({ content: KANEO_TEXT.notConfigured });

    try {
        const send = entry.action === `add` ? sendToTask : sendAsNewTask;
        const result = await send({ api: kaneo.api, client: interaction.client, webUrl: kaneo.webUrl }, entry.request, match);
        logger.log(`INFO`, `\`${interaction.user.tag}\` sent a Discord message to Kaneo (${match.workspace.name})`);
        return await interaction.editReply(replyWithUndo(result));
    } catch (error) {
        logger.log(`ERROR`, `Sending a Discord message to Kaneo failed: ${error.message}`, error);
        return await interaction.editReply({ content: describeKaneoError(error) });
    }
}

async function undo(/** @type ButtonInteraction */ interaction, pendingId) {
    // swap the button out right away so a second click can't run twice
    await interaction.update({ content: `Undoing…`, components: [] });

    const entry = takePending(pendingId);
    if (!entry?.undo) return await interaction.editReply({ content: KANEO_TEXT.undoExpired });

    const kaneo = getKaneo();
    if (!kaneo) return await interaction.editReply({ content: KANEO_TEXT.notConfigured });

    try {
        const content = await undoSend(kaneo.api, entry.undo);
        logger.log(`INFO`, `\`${interaction.user.tag}\` undid a Kaneo send (${entry.undo.ticket})`);
        return await interaction.editReply({ content });
    } catch (error) {
        logger.log(`ERROR`, `Undoing a Kaneo send failed: ${error.message}`, error);
        // offer the button again so they can retry
        return await interaction.editReply({ content: describeKaneoError(error, `Nothing was undone.`), components: [undoRow(savePending(entry))] });
    }
}
