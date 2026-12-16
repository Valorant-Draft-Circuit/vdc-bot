const { MessageContextMenuCommandInteraction, MessageFlags } = require(`discord.js`);

const { getKaneo } = require(`../../helpers/kaneo/api`);
const { KANEO_TEXT, defaultTitle } = require(`../../helpers/kaneo/format`);
const { extractMessage } = require(`../../helpers/kaneo/forward`);
const { newPopup } = require(`../../helpers/kaneo/popups`);

module.exports = {

    /** Right-click a message → Apps → New Kaneo task. The popup is handled by modals/kaneoNew.js */
    name: `New Kaneo task`,

    async execute(/** @type MessageContextMenuCommandInteraction */ interaction) {
        if (!getKaneo()) return await interaction.reply({ content: KANEO_TEXT.notConfigured, flags: MessageFlags.Ephemeral });

        // a popup has to open within 3 seconds and can't be deferred, so no Kaneo calls here
        const message = extractMessage(interaction.targetMessage);
        const title = defaultTitle(message.text, message.authorDisplayName);
        return await interaction.showModal(newPopup(interaction.targetMessage.channelId, interaction.targetId, title));
    }
};
