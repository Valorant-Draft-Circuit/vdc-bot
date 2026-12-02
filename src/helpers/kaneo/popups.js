/**
 * The popups behind the "Add to Kaneo task" and "New Kaneo task" right-click actions, and what
 * happens when one is submitted. Discord glue, so unlike the other Kaneo helpers it logs.
 */

const { ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle } = require(`discord.js`);

const { describeKaneoError } = require(`./api.js`);
const { savePending, choicePrompt, choiceRows } = require(`./choice.js`);
const { sendToTask, sendAsNewTask } = require(`./forward.js`);
const { replyWithUndo } = require(`./undo.js`);

/** Input custom IDs inside the popups */
const FIELDS = { ticket: `ticket`, project: `project`, title: `title`, note: `note` };

const noteLabel = () => new LabelBuilder()
    .setLabel(`Note`)
    .setDescription(`Optional. Added under the message.`)
    .setTextInputComponent(new TextInputBuilder().setCustomId(FIELDS.note).setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000));

/**
 * The channel and message IDs ride in the custom ID, since a popup submit doesn't say which
 * message was right-clicked; interactionCreate hands them to the modal handler as arguments
 */
function addPopup(channelId, messageId) {
    return new ModalBuilder()
        .setCustomId(`kaneoAdd-${channelId}-${messageId}`)
        .setTitle(`Add to Kaneo task`)
        .addLabelComponents(
            new LabelBuilder()
                .setLabel(`Task ID`)
                .setTextInputComponent(new TextInputBuilder().setCustomId(FIELDS.ticket).setStyle(TextInputStyle.Short).setPlaceholder(`BOT-1`).setRequired(true).setMaxLength(32)),
            noteLabel(),
        );
}

/** @param {string} title pre-filled from the message's first line */
function newPopup(channelId, messageId, title) {
    return new ModalBuilder()
        .setCustomId(`kaneoNew-${channelId}-${messageId}`)
        .setTitle(`New Kaneo task`)
        .addLabelComponents(
            new LabelBuilder()
                .setLabel(`Project key`)
                .setTextInputComponent(new TextInputBuilder().setCustomId(FIELDS.project).setStyle(TextInputStyle.Short).setPlaceholder(`BOT`).setRequired(true).setMaxLength(32)),
            new LabelBuilder()
                .setLabel(`Title`)
                .setTextInputComponent(new TextInputBuilder().setCustomId(FIELDS.title).setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(200).setValue(title)),
            noteLabel(),
        );
}

/** Who to credit in the forwarded block */
function senderName(interaction) {
    return interaction.member?.displayName ?? interaction.user.username;
}

/**
 * Finish a popup submit that has already been deferred: send it when the ID or key has one match,
 * ask which workspace when it has several, and say so when it has none
 * @param {import('discord.js').ModalSubmitInteraction} interaction
 * @param {{ api: object, webUrl: string }} kaneo from getKaneo()
 * @param {{ action: 'add'|'new', label: string, request: object, find: () => Promise<object[]>, notFound: string }} submit
 */
async function submitPopup(interaction, kaneo, { action, label, request, find, notFound }) {
    try {
        const matches = await find();
        if (!matches.length) return await interaction.editReply(notFound);

        if (matches.length > 1) {
            const id = savePending({ action, request, matches });
            return await interaction.editReply({ content: choicePrompt(label), components: choiceRows(id, matches) });
        }

        const send = action === `add` ? sendToTask : sendAsNewTask;
        const result = await send({ api: kaneo.api, client: interaction.client, webUrl: kaneo.webUrl }, request, matches[0]);
        logger.log(`INFO`, `\`${interaction.user.tag}\` sent a Discord message to Kaneo (${matches[0].workspace.name})`);
        return await interaction.editReply(replyWithUndo(result));
    } catch (error) {
        logger.log(`ERROR`, `Sending a Discord message to Kaneo failed: ${error.message}`, error);
        return await interaction.editReply(describeKaneoError(error));
    }
}

module.exports = { FIELDS, addPopup, newPopup, senderName, submitPopup };
