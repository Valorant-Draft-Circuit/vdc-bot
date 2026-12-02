const { MessageContextMenuCommandInteraction, MessageFlags } = require(`discord.js`);

const { getKaneo } = require(`../../helpers/kaneo/api`);
const { KANEO_TEXT } = require(`../../helpers/kaneo/format`);
const { addPopup } = require(`../../helpers/kaneo/popups`);

module.exports = {

    /** Right-click a message → Apps → Add to Kaneo task. The popup is handled by modals/kaneoAdd.js */
    name: `Add to Kaneo task`,

    async execute(/** @type MessageContextMenuCommandInteraction */ interaction) {
        if (!getKaneo()) return await interaction.reply({ content: KANEO_TEXT.notConfigured, flags: MessageFlags.Ephemeral });

        // a popup has to open within 3 seconds and can't be deferred, so no Kaneo calls here
        return await interaction.showModal(addPopup(interaction.targetMessage.channelId, interaction.targetId));
    }
};
