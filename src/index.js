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
const adminApiKey = process.env.ADMIN_API_KEY?.trim();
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
  const launcherVersion = runtimeLauncherVersion || launcher.version || 'ยังไม่มีข้อมูล';
  const status = String(runtimeServerStatus ?? readJson(statusFile).status ?? 'closed').toLowerCase();
  const open = status === 'open';
  return new EmbedBuilder()
    .setTitle('Mirage Server Status')
    .setColor(open ? 0x35c46a : 0xd94b4b)
    .addFields(
      { name: 'Launcher', value: `v${launcherVersion}`, inline: true },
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
let runtimeServerStatus = null;
let runtimeLauncherVersion = null;

async function loadServerStatusFromDiscord() {
  if (runtimeServerStatus) return runtimeServerStatus;
  if (!client.isReady()) return 'closed';
  const target = guildId ? configured(guildId, 'serverst') : null;
  const channelId = process.env.SERVER_STATUS_CHANNEL_ID?.trim() || target?.channelId;
  if (channelId && client.isReady()) {
    const channel = await client.channels.fetch(channelId).catch(() => null);
    const messages = channel?.isTextBased() && channel.messages
      ? await channel.messages.fetch({ limit: 10 }).catch(() => null)
      : null;
    const statusMessage = messages?.find(message => message.embeds[0]?.title === 'Mirage Server Status');
    const field = statusMessage?.embeds[0]?.fields?.find(item => item.name === 'Server');
    if (field) runtimeServerStatus = /open/i.test(field.value) ? 'open' : 'closed';
    const launcherField = statusMessage?.embeds[0]?.fields?.find(item => item.name === 'Launcher');
    const versionMatch = launcherField?.value.match(/^v(.+)$/);
    if (versionMatch && versionMatch[1] !== 'ยังไม่มีข้อมูล') runtimeLauncherVersion = versionMatch[1];
  }
  runtimeServerStatus ||= 'closed';
  return runtimeServerStatus;
}

function sendJson(res, statusCode, body) {
  res.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function hasAdminKey(req) {
  return Boolean(adminApiKey) && req.headers['x-admin-key'] === adminApiKey;
}

async function readBody(req, maxBytes = 16384) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new Error('request_too_large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

async function getVerifyChannel() {
  const id = process.env.VERIFYPP_CHANNEL_ID?.trim() ||
    (guildId ? configured(guildId, 'verifypp') : null);
  return id ? client.channels.fetch(id).catch(() => null) : null;
}

function embedField(embed, name) {
  return embed?.fields?.find(field => field.name.toLowerCase() === name.toLowerCase())?.value || '';
}

async function listVerificationRequests() {
  const channel = await getVerifyChannel();
  if (!channel?.isTextBased() || !channel.messages) throw new Error('verify_channel_not_configured');
  const messages = await channel.messages.fetch({ limit: 100 });
  return [...messages.values()]
    .filter(message => message.author.id === client.user.id && message.embeds[0]?.title === 'Mirage Verification Request')
    .map(message => {
      const embed = message.embeds[0];
      return {
        id: message.id,
        userId: embedField(embed, 'Discord user ID'),
        discordId: embedField(embed, 'Discord ID'),
        steamId: embedField(embed, 'Steam ID'),
        steamName: embedField(embed, 'Steam name'),
        status: embedField(embed, 'Status'),
        createdAt: message.createdAt.toISOString(),
      };
    })
    .filter(request => request.status.startsWith('⏳') || request.status.toLowerCase() === 'pending')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

// Render Web Services require an HTTP listener. Keep this endpoint tiny so it
// only answers health checks and does not poll any external service.
const healthServer = http.createServer(async (req, res) => {
  const pathname = new URL(req.url || '/', 'http://localhost').pathname;
  if (req.method === 'GET' && (pathname === '/' || pathname === '/healthz')) {
    sendJson(res, 200, { ok: true, service: 'mirage-discord-bot' });
    return;
  }
  if (req.method === 'GET' && pathname === '/api/server-status') {
    const status = await loadServerStatusFromDiscord();
    sendJson(res, 200, { status });
    return;
  }
  if (pathname.startsWith('/api/')) {
    if (!hasAdminKey(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
    try {
      if (req.method === 'GET' && pathname === '/api/verification-requests') {
        if (!client.isReady()) return sendJson(res, 503, { ok: false, error: 'bot_not_ready' });
        const requests = await listVerificationRequests();
        return sendJson(res, 200, { requests });
      }
      if (req.method === 'POST' && pathname === '/api/server-status') {
        if (!client.isReady()) return sendJson(res, 503, { ok: false, error: 'bot_not_ready' });
        const body = await readBody(req);
        const status = String(body.status || '').toLowerCase();
        if (!['open', 'closed'].includes(status)) return sendJson(res, 400, { ok: false, error: 'invalid_status' });
        runtimeServerStatus = status;
        if (typeof body.launcherVersion === 'string') runtimeLauncherVersion = body.launcherVersion.trim().slice(0, 40) || null;
        await refreshStatusEmbeds();
        return sendJson(res, 200, { ok: true, status });
      }
      const decisionMatch = pathname.match(/^\/api\/verification-requests\/([0-9]+)\/decision$/);
      if (req.method === 'POST' && decisionMatch) {
        const body = await readBody(req);
        const status = String(body.status || '').toLowerCase();
        if (!['approved', 'rejected'].includes(status)) return sendJson(res, 400, { ok: false, error: 'invalid_decision' });
        const channel = await getVerifyChannel();
        if (!channel?.isTextBased()) return sendJson(res, 503, { ok: false, error: 'verify_channel_not_configured' });
        const message = await channel.messages.fetch(decisionMatch[1]).catch(() => null);
        if (!message || message.embeds[0]?.title !== 'Mirage Verification Request') return sendJson(res, 404, { ok: false, error: 'request_not_found' });
        const old = message.embeds[0];
        if (!(embedField(old, 'Status').startsWith('⏳') || embedField(old, 'Status').toLowerCase() === 'pending'))
          return sendJson(res, 409, { ok: false, error: 'request_already_decided' });
        const userId = embedField(old, 'Discord user ID');
        if (status === 'approved') {
          const targetGuild = message.guild;
          const member = await targetGuild.members.fetch(userId).catch(() => null);
          if (!member) return sendJson(res, 404, { ok: false, error: 'member_not_found' });
          let role = targetGuild.roles.cache.find(item => item.name === 'Verified');
          role ||= await targetGuild.roles.create({ name: 'Verified', reason: 'Mirage ADMIN approved verification request' });
          await member.roles.add(role, 'Mirage ADMIN approved verification request');
        }
        const updated = EmbedBuilder.from(old)
          .setColor(status === 'approved' ? 0x35c46a : 0xd94b4b)
          .setFields(old.fields.map(field => field.name === 'Status'
            ? { name: 'Status', value: status === 'approved' ? '✅ Approved' : '❌ Rejected', inline: field.inline }
            : field))
          .setTimestamp();
        await message.edit({ embeds: [updated] });
        return sendJson(res, 200, { ok: true, status });
      }
      return sendJson(res, 404, { ok: false, error: 'not_found' });
    } catch (error) {
      const statusCode = error.message === 'request_too_large' ? 413 : 500;
      console.error('Admin API request failed:', error.message);
      return sendJson(res, statusCode, { ok: false, error: error.message || 'internal_error' });
    }
  }
  sendJson(res, 404, { ok: false, error: 'not_found' });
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
  const steamId = new TextInputBuilder().setCustomId('steam_id').setLabel('Steam ID (SteamID64)')
    .setPlaceholder('เช่น 76561199409818523').setStyle(TextInputStyle.Short).setMaxLength(20).setRequired(true);
  const steamName = new TextInputBuilder().setCustomId('steam_name').setLabel('Steam name')
    .setPlaceholder('ชื่อ Steam').setStyle(TextInputStyle.Short).setMaxLength(64).setRequired(true);
  return modal.addComponents(
    new ActionRowBuilder().addComponents(discordId),
    new ActionRowBuilder().addComponents(steamId),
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
        .setDescription('กดปุ่มด้านล่าง กรอก Discord ID, Steam ID และ Steam name แล้วรอแอดมินอนุมัติใน Mirage ADMIN.')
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
    const previousTarget = configured(interaction.guildId, 'serverst');
    if (previousTarget?.messageId && previousTarget.channelId) {
      const previousChannel = await interaction.guild.channels.fetch(previousTarget.channelId).catch(() => null);
      const previous = previousChannel?.isTextBased()
        ? await previousChannel.messages.fetch(previousTarget.messageId).catch(() => null)
        : null;
      if (previous) await previous.delete().catch(error => console.error('Old status embed delete failed:', error.message));
    } else {
      const recent = await channel.messages.fetch({ limit: 10 }).catch(() => null);
      const previousMessageId = recent?.find(message => message.embeds[0]?.title === 'Mirage Server Status')?.id;
      const previous = previousMessageId ? await channel.messages.fetch(previousMessageId).catch(() => null) : null;
      if (previous) await previous.delete().catch(error => console.error('Old status embed delete failed:', error.message));
    }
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
  const steamId = interaction.fields.getTextInputValue('steam_id').trim();
  const steamName = interaction.fields.getTextInputValue('steam_name').trim();
  if (!/^\d{5,20}$/.test(rawId) || rawId !== interaction.user.id) {
    await logVerification(interaction, false, 'Discord ID ไม่ตรงกับบัญชีที่กด Verify', steamName);
    return interaction.reply({ content: 'Discord ID ไม่ตรงกับบัญชีที่กด Verify', ephemeral: true });
  }
  if (!/^\d{5,20}$/.test(steamId)) {
    await logVerification(interaction, false, 'Steam ID ต้องเป็นตัวเลข 5–20 หลัก', steamName);
    return interaction.reply({ content: 'Steam ID ต้องเป็นตัวเลข 5–20 หลัก', ephemeral: true });
  }
  const channel = await getVerifyChannel();
  if (!channel?.isTextBased()) {
    return interaction.reply({ content: 'ยังไม่ได้ตั้งห้องรับคำขอ Verify กรุณาให้แอดมินตั้ง /setup verifypp ก่อน', ephemeral: true });
  }
  const safeName = steamName.replace(/[`*_~|>\\]/g, '\\$&').slice(0, 200) || 'ไม่ระบุ';
  const requestEmbed = new EmbedBuilder()
    .setTitle('Mirage Verification Request')
    .setColor(0xf0ad4e)
    .addFields(
      { name: 'Discord user ID', value: interaction.user.id, inline: true },
      { name: 'Discord ID', value: rawId, inline: true },
      { name: 'Steam ID', value: steamId, inline: true },
      { name: 'Steam name', value: safeName },
      { name: 'Status', value: '⏳ Pending admin approval' },
    )
    .setTimestamp();
  await channel.send({ embeds: [requestEmbed] });
  await interaction.reply({ content: 'ส่งคำขอ Verify แล้ว รอแอดมินตรวจและอนุมัติใน Mirage ADMIN', ephemeral: true });
}

let updateTimer;
async function refreshStatusEmbeds() {
  let firstError = null;
  let foundChannel = false;
  for (const guild of client.guilds.cache.values()) {
    const savedTarget = configured(guild.id, 'serverst');
    const channelId = process.env.SERVER_STATUS_CHANNEL_ID?.trim() || savedTarget?.channelId;
    if (!channelId) continue;
    foundChannel = true;
    try {
      const channel = await guild.channels.fetch(channelId);
      if (!channel?.isTextBased()) continue;
      let oldMessageId = savedTarget?.messageId;
      if (!oldMessageId) {
        const recent = await channel.messages.fetch({ limit: 10 });
        oldMessageId = recent.find(message => message.embeds[0]?.title === 'Mirage Server Status')?.id;
      }
      const replacement = await channel.send({ embeds: [serverStatusEmbed()] });
      if (oldMessageId) {
        const previous = await channel.messages.fetch(oldMessageId).catch(() => null);
        if (previous) await previous.delete();
      }
      saveSetting(guild.id, 'serverst', { channelId, messageId: replacement.id });
    } catch (error) {
      firstError ||= error;
      if (error.code !== 10008 && error.code !== 10003 && error.code !== 50001) {
        console.error('Status embed refresh failed:', error.message);
      }
    }
  }
  if (!foundChannel) throw new Error('server_status_channel_not_configured');
  if (firstError) throw firstError;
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
