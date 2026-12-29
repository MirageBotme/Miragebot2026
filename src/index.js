require('dotenv').config();

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const chokidar = require('chokidar');
const {
  ActionRowBuilder,
  ActivityType,
  ButtonBuilder,
  ButtonStyle,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  ModalBuilder,
  PermissionFlagsBits,
  REST,
  Routes,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');

const token = process.env.DISCORD_TOKEN?.trim();
const clientId = process.env.CLIENT_ID?.trim();
const guildId = process.env.GUILD_ID?.trim();
if (!token || !clientId) {
  throw new Error('กรุณาตั้ง DISCORD_TOKEN และ CLIENT_ID ในไฟล์ .env');
}

const localAppData = process.env.LOCALAPPDATA || path.join(process.env.HOME || '.', 'AppData', 'Local');
const adminRoot = path.join(localAppData, 'HSH SovereignSoul');
const launcherFile = path.join(adminRoot, 'launcher-update-local', 'latest.json');
const statusFile = path.join(adminRoot, 'server-status.json');
const dataDir = path.join(__dirname, '..', 'bot-data');
const settingsFile = path.join(dataDir, 'settings.json');
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(adminRoot, { recursive: true });

function readJson(file, fallback = {}) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return fallback; }
}

function readSettings() {
  const data = readJson(settingsFile, {});
  return data && typeof data === 'object' ? data : {};
}

function saveSetting(guildIdValue, key, value) {
  const data = readSettings();
  data[guildIdValue] ||= {};
  data[guildIdValue][key] = value;
  const tempFile = `${settingsFile}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tempFile, settingsFile);
}

function configured(guildIdValue, key) {
  return readSettings()[guildIdValue]?.[key] || null;
}

function serverStatusEmbed() {
  const launcher = readJson(launcherFile);
  const status = String(readJson(statusFile).status || 'closed').toLowerCase();
  const open = status === 'open';
  return new EmbedBuilder()
    .setTitle('Mirage Server Status')
    .setColor(open ? 0x35c46a : 0xd94b4b)
    .addFields(
      { name: 'Launcher', value: `v${launcher.version || 'ยังไม่มีข้อมูล'}`, inline: true },
      { name: 'Server', value: open ? '🟢 Open' : '🔴 Closed', inline: true },
    )
    .setFooter({ text: 'อัปเดตเมื่อข้อมูลใน Mirage ADMIN เปลี่ยน' });
}

const setupCommand = new SlashCommandBuilder()
  .setName('setup')
  .setDescription('ตั้งค่าระบบ Mirage')
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .addSubcommand(sub => sub.setName('verify').setDescription('ตั้งห้องปุ่ม Verify')
    .addChannelOption(opt => opt.setName('channel').setDescription('ห้องที่จะวางปุ่ม Verify').setRequired(true)))
  .addSubcommand(sub => sub.setName('verifypp').setDescription('ตั้งห้องรับผล Verify')
    .addChannelOption(opt => opt.setName('channel').setDescription('ห้องสำหรับกล่องผล Verify').setRequired(true)))
  .addSubcommand(sub => sub.setName('dnth').setDescription('ตั้งห้องดักสแปม: ผู้พิมพ์จะถูกแบนถาวร')
    .addChannelOption(opt => opt.setName('channel').setDescription('ห้องที่เปิด dnth').setRequired(true)))
  .addSubcommand(sub => sub.setName('serverst').setDescription('ตั้งห้องแสดงสถานะ Launcher และ Server')
    .addChannelOption(opt => opt.setName('channel').setDescription('ห้องสำหรับ embed สถานะ').setRequired(true)));

const client = new Client({ intents: [
  GatewayIntentBits.Guilds,
  GatewayIntentBits.GuildMessages,
  GatewayIntentBits.MessageContent,
] });

// Render Web Services require an HTTP listener. Keep this endpoint tiny so it
// only answers health checks and does not poll any external service.
const healthServer = http.createServer((req, res) => {
  const pathname = new URL(req.url || '/', 'http://localhost').pathname;
  if (req.method === 'GET' && (pathname === '/' || pathname === '/healthz')) {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ok: true, service: 'mirage-discord-bot' }));
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ ok: false, error: 'not_found' }));
});
healthServer.listen(Number(process.env.PORT || 10000), '0.0.0.0', () => {
  console.log(`HTTP health endpoint listening on port ${process.env.PORT || 10000}`);
});

async function registerCommands() {
  const rest = new REST({ version: '10' }).setToken(token);
  const route = guildId ? Routes.applicationGuildCommands(clientId, guildId) : Routes.applicationCommands(clientId);
  await rest.put(route, { body: [setupCommand.toJSON()] });
  console.log(guildId ? `Slash commands synced to guild ${guildId}` : 'Global slash commands synced');
}

function verifyView() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('mirage:verify').setLabel('Verify').setStyle(ButtonStyle.Success),
  );
}

function verificationModal() {
  const modal = new ModalBuilder().setCustomId('mirage:verify-form').setTitle('ยืนยันตัวตน Mirage');
  const discordId = new TextInputBuilder().setCustomId('discord_id').setLabel('Discord ID ของคุณ')
    .setPlaceholder('ตัวเลข Discord ID').setStyle(TextInputStyle.Short).setMaxLength(20).setRequired(true);
  const steamName = new TextInputBuilder().setCustomId('steam_name').setLabel('Steam name')
    .setPlaceholder('ชื่อ Steam').setStyle(TextInputStyle.Short).setMaxLength(64).setRequired(true);
  return modal.addComponents(
    new ActionRowBuilder().addComponents(discordId),
    new ActionRowBuilder().addComponents(steamName),
  );
}

async function setup(interaction) {
  if (!interaction.memberPermissions?.has('Administrator')) {
    await interaction.reply({ content: 'ต้องเป็นผู้ดูแลเซิร์ฟเวอร์', ephemeral: true });
    return;
  }
  const sub = interaction.options.getSubcommand();
  const channel = interaction.options.getChannel('channel');
  if (!channel?.isTextBased() || !channel.guild) {
    await interaction.reply({ content: 'กรุณาเลือกห้องข้อความในเซิร์ฟเวอร์', ephemeral: true });
    return;
  }

  if (sub === 'verify') {
    await channel.send({
      embeds: [new EmbedBuilder().setTitle('Mirage Verification')
        .setDescription('กดปุ่มด้านล่างและกรอก Discord ID กับ Steam name เพื่อยืนยันตัวตน.')
        .setColor(0x5865f2)],
      components: [verifyView()],
    });
    saveSetting(interaction.guildId, 'verify', channel.id);
    await interaction.reply({ content: `ตั้งค่าห้อง Verify เป็น ${channel} แล้ว`, ephemeral: true });
  } else if (sub === 'verifypp') {
    saveSetting(interaction.guildId, 'verifypp', channel.id);
    await interaction.reply({ content: `ตั้งห้องผล Verify เป็น ${channel} แล้ว`, ephemeral: true });
  } else if (sub === 'dnth') {
    saveSetting(interaction.guildId, 'dnth', channel.id);
    await interaction.reply({ content: `เปิด dnth ใน ${channel} แล้ว สมาชิกที่ส่งข้อความจะถูกแบนถาวรทันที`, ephemeral: true });
  } else if (sub === 'serverst') {
    const message = await channel.send({ embeds: [serverStatusEmbed()] });
    saveSetting(interaction.guildId, 'serverst', { channelId: channel.id, messageId: message.id });
    await interaction.reply({ content: `ตั้ง embed สถานะใน ${channel} แล้ว`, ephemeral: true });
  }
}

async function logVerification(interaction, verified, reason, steamName) {
  const channelId = configured(interaction.guildId, 'verifypp');
  const channel = channelId ? await interaction.guild.channels.fetch(channelId).catch(() => null) : null;
  if (!channel?.isTextBased()) return;
  const safeSteam = steamName.replace(/[`*_~|>\\]/g, '\\$&').slice(0, 256) || 'ไม่ระบุ';
  const embed = new EmbedBuilder()
    .setTitle('Mirage Verify Result')
    .setColor(verified ? 0x35c46a : 0xd94b4b)
    .addFields(
      { name: 'Discord', value: `${interaction.user} (\`${interaction.user.id}\`)` },
      { name: 'Steam name', value: safeSteam },
      { name: 'สถานะ', value: verified ? '✅ Verified' : `❌ Not Verified\n${reason}` },
    )
    .setTimestamp();
  await channel.send({ embeds: [embed] });
}

async function handleVerify(interaction) {
  const rawId = interaction.fields.getTextInputValue('discord_id').trim();
  const steamName = interaction.fields.getTextInputValue('steam_name').trim();
  let verified = false;
  let reason = '';
  if (!/^\d{5,20}$/.test(rawId) || rawId !== interaction.user.id) {
    reason = 'Discord ID ไม่ตรงกับบัญชีที่กด Verify';
  } else {
    const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
    if (!member) {
      reason = 'ไม่พบสมาชิกในเซิร์ฟเวอร์';
    } else {
      let role = interaction.guild.roles.cache.find(item => item.name === 'Verified');
      try {
        role ||= await interaction.guild.roles.create({ name: 'Verified', reason: 'Mirage verification' });
        await member.roles.add(role, `Verified; Steam name: ${steamName}`);
        verified = true;
      } catch (error) {
        reason = error.code === 50013 ? 'บอทไม่มีสิทธิ์สร้างหรือมอบ role Verified' : 'ระบบมอบ role เกิดข้อผิดพลาด';
        console.error('Verify role assignment failed:', error.message);
      }
    }
  }
  await logVerification(interaction, verified, reason, steamName).catch(error => console.error('Verify result log failed:', error.message));
  await interaction.reply({
    content: verified
      ? `ยืนยันแล้ว · Steam name: **${steamName.replace(/[*_~|`\\]/g, '')}**`
      : (reason || 'ยืนยันไม่สำเร็จ'),
    ephemeral: true,
  });
}

let updateTimer;
async function refreshStatusEmbeds() {
  for (const guild of client.guilds.cache.values()) {
    const target = configured(guild.id, 'serverst');
    if (!target?.channelId || !target?.messageId) continue;
    try {
      const channel = await guild.channels.fetch(target.channelId);
      if (!channel?.isTextBased()) continue;
      const message = await channel.messages.fetch(target.messageId);
      await message.edit({ embeds: [serverStatusEmbed()] });
    } catch (error) {
      if (error.code !== 10008 && error.code !== 10003 && error.code !== 50001) {
        console.error('Status embed refresh failed:', error.message);
      }
    }
  }
}

function watchAdminFiles() {
  chokidar.watch([launcherFile, statusFile], { ignoreInitial: true, awaitWriteFinish: { stabilityThreshold: 700, pollInterval: 100 } })
    .on('all', event => {
      if (!['add', 'change'].includes(event)) return;
      clearTimeout(updateTimer);
      updateTimer = setTimeout(() => refreshStatusEmbeds().catch(console.error), 900);
    })
    .on('error', error => console.error('Mirage ADMIN watcher error:', error.message));
}

client.once(Events.ClientReady, async readyClient => {
  console.log(`Logged in as ${readyClient.user.tag}`);
  readyClient.user.setActivity('Mirage server', { type: ActivityType.Watching });
  try { await registerCommands(); }
  catch (error) { console.error('Slash command sync failed:', error.message); }
  watchAdminFiles();
});

client.on(Events.InteractionCreate, async interaction => {
  try {
    if (interaction.isChatInputCommand() && interaction.commandName === 'setup') await setup(interaction);
    else if (interaction.isButton() && interaction.customId === 'mirage:verify') await interaction.showModal(verificationModal());
    else if (interaction.isModalSubmit() && interaction.customId === 'mirage:verify-form') await handleVerify(interaction);
  } catch (error) {
    console.error('Interaction failed:', error);
    const payload = { content: 'เกิดข้อผิดพลาด กรุณาตรวจสอบสิทธิ์บอทและลองอีกครั้ง', ephemeral: true };
    if (interaction.deferred || interaction.replied) await interaction.followUp(payload).catch(() => {});
    else await interaction.reply(payload).catch(() => {});
  }
});

client.on(Events.MessageCreate, async message => {
  if (!message.guild || message.author.bot || configured(message.guild.id, 'dnth') !== message.channel.id) return;
  try {
    await message.guild.members.ban(message.author.id, {
      reason: 'Mirage dnth: message sent in restricted channel',
      deleteMessageSeconds: 0,
    });
  } catch (error) {
    console.error(`dnth ban failed for ${message.author.tag}:`, error.message);
  }
});

process.once('SIGINT', async () => {
  healthServer.close();
  await client.destroy();
  process.exit(0);
});
process.once('SIGTERM', async () => {
  healthServer.close();
  await client.destroy();
  process.exit(0);
});
client.login(token);
