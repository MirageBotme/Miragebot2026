require('dotenv').config();

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const chokidar = require('chokidar');
const {
  AttachmentBuilder,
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
const serverOpenImage = path.join(__dirname, '..', 'assets', 'server-open.jpeg');
const serverOpenImageMarker = 'Mirage Server Open Announcement';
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
    .addChannelOption(opt => opt.setName('channel').setDescription('ห้องที่จะวางปุ่ม Verify').setRequired(true))
    .addRoleOption(opt => opt.setName('verified_role').setDescription('ยศเมื่อผ่าน Verify').setRequired(true))
    .addRoleOption(opt => opt.setName('not_verified_role').setDescription('ยศระหว่างรอหรือไม่ผ่าน').setRequired(true)))
  .addSubcommand(sub => sub.setName('verifypp').setDescription('ตั้งห้องรับผล Verify')
    .addChannelOption(opt => opt.setName('channel').setDescription('ห้องสำหรับกล่องผล Verify').setRequired(true)))
  .addSubcommand(sub => sub.setName('dnth').setDescription('ตั้งห้องดักสแปม: ผู้พิมพ์จะถูกแบนถาวร')
    .addChannelOption(opt => opt.setName('channel').setDescription('ห้องที่เปิด dnth').setRequired(true)))
  .addSubcommand(sub => sub.setName('serverst').setDescription('ตั้งห้องแสดงสถานะ Launcher และ Server')
    .addChannelOption(opt => opt.setName('channel').setDescription('ห้องสำหรับ embed สถานะ').setRequired(true)));

const client = new Client({ intents: [
  GatewayIntentBits.Guilds,
  GatewayIntentBits.GuildMembers,
  GatewayIntentBits.GuildMessages,
  GatewayIntentBits.MessageContent,
] });
let runtimeServerStatus = null;
let runtimeLauncherVersion = null;
let approvedWhitelistCache = null;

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

async function getVerifyChannel(targetGuildId = guildId) {
  const id = process.env.VERIFYPP_CHANNEL_ID?.trim() ||
    (targetGuildId ? configured(targetGuildId, 'verifypp') : null);
  if (!id) return null;
  return client.channels.cache.get(id) || await client.channels.fetch(id).catch(error => {
    console.error('Verify channel fetch failed:', error.message);
    return null;
  });
}

function embedField(embed, name) {
  return embed?.fields?.find(field => field.name.toLowerCase() === name.toLowerCase())?.value || '';
}

async function getApprovedWhitelist() {
  if (approvedWhitelistCache) return approvedWhitelistCache;
  const channel = await getVerifyChannel();
  if (!channel?.isTextBased() || !channel.messages) throw new Error('verify_channel_not_configured');
  const approved = new Map();
  let before;
  while (true) {
    const messages = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    for (const message of messages.values()) {
      const embed = message.embeds[0];
      if (message.author.id !== client.user.id || embed?.title !== 'Mirage Verification Request') continue;
      if (!embedField(embed, 'Status').startsWith('✅ Verified')) continue;
      const steamId = embedField(embed, 'Steam ID');
      if (/^\d{5,20}$/.test(steamId) && !approved.has(steamId)) {
        approved.set(steamId, embedField(embed, 'Steam name'));
      }
    }
    if (messages.size < 100) break;
    before = messages.last()?.id;
    if (!before) break;
  }
  approvedWhitelistCache = approved;
  return approved;
}

// Render health endpoint and event-driven bot bridge; no polling loop is used.
const healthServer = http.createServer(async (req, res) => {
  const pathname = new URL(req.url || '/', 'http://localhost').pathname;
  if (['GET', 'HEAD'].includes(req.method) && (pathname === '/' || pathname === '/health' || pathname === '/healthz')) {
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end();
    } else {
      sendJson(res, 200, { ok: true, service: 'mirage-discord-bot' });
    }
    return;
  }
  if (req.method === 'GET' && pathname === '/api/server-status') {
    const status = await loadServerStatusFromDiscord();
    sendJson(res, 200, { status });
    return;
  }
  if (req.method === 'GET' && pathname === '/api/launcher-state') {
    try {
      const status = await loadServerStatusFromDiscord();
      const steamId = new URL(req.url || '/', 'http://localhost').searchParams.get('steamId') || '';
      let approved = new Map();
      if (/^\d{5,20}$/.test(steamId) && client.isReady()) {
        try { approved = await getApprovedWhitelist(); }
        catch (error) { console.error('Approved whitelist read failed:', error.message); }
      }
      sendJson(res, 200, { status, whitelisted: approved.has(steamId), steamName: approved.get(steamId) || '' });
    } catch (error) {
      console.error('Launcher state request failed:', error.message);
      sendJson(res, 503, { status: 'closed', whitelisted: false, error: error.message });
    }
    return;
  }
  if (pathname.startsWith('/api/')) {
    if (!hasAdminKey(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
    try {
      if (req.method === 'GET' && pathname === '/api/approved-whitelist') {
        if (!client.isReady()) return sendJson(res, 503, { ok: false, error: 'bot_not_ready' });
        const approved = await getApprovedWhitelist();
        return sendJson(res, 200, {
          entries: [...approved].map(([steamId, name]) => ({ steamId, name })),
        });
      }
      if (req.method === 'POST' && pathname === '/api/server-status') {
        if (!client.isReady()) return sendJson(res, 503, { ok: false, error: 'bot_not_ready' });
        const body = await readBody(req);
        const status = String(body.status || '').toLowerCase();
        if (!['open', 'closed'].includes(status)) return sendJson(res, 400, { ok: false, error: 'invalid_status' });
        const previousStatus = await loadServerStatusFromDiscord();
        const previousVersion = runtimeLauncherVersion;
        runtimeServerStatus = status;
        if (typeof body.launcherVersion === 'string') runtimeLauncherVersion = body.launcherVersion.trim().slice(0, 40) || null;
        try {
          await refreshStatusEmbeds({
            announceOpen: previousStatus !== 'open' && status === 'open',
            clearOpenImage: previousStatus === 'open' && status === 'closed',
          });
        } catch (error) {
          runtimeServerStatus = previousStatus;
          runtimeLauncherVersion = previousVersion;
          throw error;
        }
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

function verificationDecisionView() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('mirage:verify-approve').setLabel('Verify').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('mirage:verify-reject').setLabel('ไม่ Verify').setStyle(ButtonStyle.Danger),
  );
}

async function verificationRole(guild, kind) {
  const roleSettings = configured(guild.id, 'verificationRoles') || {};
  const envRoleId = kind === 'verified'
    ? process.env.VERIFIED_ROLE_ID?.trim()
    : process.env.NOT_VERIFIED_ROLE_ID?.trim();
  const roleId = envRoleId || (kind === 'verified' ? roleSettings.verified : roleSettings.notVerified);
  const selected = roleId ? await guild.roles.fetch(roleId).catch(() => null) : null;
  if (selected) return selected;
  const fallbackName = kind === 'verified' ? 'Verified' : 'Not Verified';
  return guild.roles.cache.find(role => role.name === fallbackName) || null;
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
  // Acknowledge slash commands before doing channel/role API calls. Discord
  // requires an initial response within 3 seconds; these calls can occasionally
  // take longer, which otherwise appears as "The application did not respond".
  await interaction.deferReply({ ephemeral: true });
  if (!interaction.memberPermissions?.has('Administrator')) {
    await interaction.editReply({ content: 'ต้องเป็นผู้ดูแลเซิร์ฟเวอร์' });
    return;
  }
  const sub = interaction.options.getSubcommand();
  const channel = interaction.options.getChannel('channel');
  if (!channel?.isTextBased() || !channel.guild) {
    await interaction.editReply({ content: 'กรุณาเลือกห้องข้อความในเซิร์ฟเวอร์' });
    return;
  }

  if (sub === 'verify') {
    const verifiedRole = interaction.options.getRole('verified_role');
    const notVerifiedRole = interaction.options.getRole('not_verified_role');
    if (verifiedRole.id === notVerifiedRole.id) {
      await interaction.editReply({ content: 'กรุณาเลือกยศผ่านและยศไม่ผ่านให้ต่างกัน' });
      return;
    }
    saveSetting(interaction.guildId, 'verificationRoles', {
      verified: verifiedRole.id,
      notVerified: notVerifiedRole.id,
    });
    await channel.send({
      embeds: [new EmbedBuilder().setTitle('Mirage Verification')
        .setDescription('กดปุ่มด้านล่าง กรอก Discord ID, Steam ID และ Steam name แล้วรอแอดมินกด Verify ในห้อง verifypp.')
        .setColor(0x5865f2)],
      components: [verifyView()],
    });
    saveSetting(interaction.guildId, 'verify', channel.id);
    await interaction.editReply({ content: `ตั้งค่าห้อง Verify เป็น ${channel} และเลือกยศ ${verifiedRole} / ${notVerifiedRole} แล้ว` });
  } else if (sub === 'verifypp') {
    saveSetting(interaction.guildId, 'verifypp', channel.id);
    approvedWhitelistCache = null;
    await interaction.editReply({ content: `ตั้งห้องผล Verify เป็น ${channel} แล้ว` });
  } else if (sub === 'dnth') {
    saveSetting(interaction.guildId, 'dnth', channel.id);
    await interaction.editReply({ content: `เปิด dnth ใน ${channel} แล้ว สมาชิกที่ส่งข้อความจะถูกแบนถาวรทันที` });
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
    await interaction.editReply({ content: `ตั้ง embed สถานะใน ${channel} แล้ว` });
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
  // Reply with visible progress immediately. A deferred reply leaves Discord's
  // indefinite "thinking" state visible if a later request stalls.
  await interaction.reply({ content: 'รับข้อมูลแล้ว กำลังตรวจ Discord ID/Steam ID และส่งคำขอ…', ephemeral: true });
  const rawId = interaction.fields.getTextInputValue('discord_id').trim();
  const steamId = interaction.fields.getTextInputValue('steam_id').trim();
  const steamName = interaction.fields.getTextInputValue('steam_name').trim();
  if (!/^\d{5,20}$/.test(rawId)) {
    await interaction.editReply('Discord ID ต้องเป็นตัวเลข 5–20 หลัก');
    void logVerification(interaction, false, 'Discord ID ต้องเป็นตัวเลข 5–20 หลัก', steamName)
      .catch(error => console.error('Verification failure log failed:', error.message));
    return;
  }
  if (!/^\d{5,20}$/.test(steamId)) {
    await interaction.editReply('Steam ID ต้องเป็นตัวเลข 5–20 หลัก');
    void logVerification(interaction, false, 'Steam ID ต้องเป็นตัวเลข 5–20 หลัก', steamName)
      .catch(error => console.error('Verification failure log failed:', error.message));
    return;
  }
  const channel = await getVerifyChannel(interaction.guildId);
  if (!channel?.isTextBased()) {
    return interaction.editReply('ยังไม่ได้ตั้งห้องรับคำขอ Verify กรุณาให้แอดมินตั้ง /setup verifypp ก่อน');
  }
  const memberRoles = interaction.member?.roles?.cache;
  const configuredVerifiedId = configured(interaction.guildId, 'verificationRoles')?.verified;
  if (configuredVerifiedId && memberRoles?.has(configuredVerifiedId)) {
    return interaction.editReply('บัญชีนี้มี role ที่ตั้งไว้สำหรับผู้ผ่าน Verify อยู่แล้ว');
  }
  const safeName = steamName.trim().slice(0, 64) || 'ไม่ระบุ';
  const discordIdMatchesSubmitter = rawId === interaction.user.id;
  const requestEmbed = new EmbedBuilder()
    .setTitle('Mirage Verification Request')
    .setColor(0xf0ad4e)
    .addFields(
      { name: 'Discord user ID', value: interaction.user.id, inline: true },
      { name: 'Discord ID', value: rawId, inline: true },
      { name: 'ผู้ส่งคำขอ', value: `${interaction.user} (ID: ${interaction.user.id})${discordIdMatchesSubmitter ? '' : '\n⚠️ ID ที่กรอกไม่ตรงกับผู้ส่ง'}` },
      { name: 'Steam ID', value: steamId, inline: true },
      { name: 'Steam name', value: safeName },
      { name: 'Status', value: '⏳ Pending admin approval' },
    )
    .setTimestamp();
  await channel.send({ embeds: [requestEmbed], components: [verificationDecisionView()] });
  await interaction.editReply('ส่งคำขอถึงแอดมินแล้ว กำลังตั้งยศ Not Verified…');
  try {
    const member = await interaction.guild.members.fetch(interaction.user.id);
    let notVerifiedRole = await verificationRole(interaction.guild, 'notVerified');
    notVerifiedRole ||= await interaction.guild.roles.create({ name: 'Not Verified', reason: 'Mirage verification pending' });
    await member.roles.add(notVerifiedRole, 'Verification request is pending admin approval');
    console.log(`Verification request sent and Not Verified role assigned: ${interaction.user.id}`);
  } catch (error) {
    console.error(`Verification request sent, but Not Verified role assignment failed for ${interaction.user.id}:`, error.message);
  }
  await interaction.editReply('ส่งคำขอ Verify แล้ว รอแอดมินกด Verify หรือ ไม่ Verify ในห้อง verifypp');
}

async function handleVerificationDecision(interaction, approved) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
    await interaction.reply({ content: 'มีเฉพาะแอดมินเท่านั้นที่ตัดสินคำขอ Verify ได้', ephemeral: true });
    return;
  }
  const old = interaction.message.embeds[0];
  if (old?.title !== 'Mirage Verification Request') {
    await interaction.reply({ content: 'ข้อความนี้ไม่ใช่คำขอ Verify', ephemeral: true });
    return;
  }
  if (!embedField(old, 'Status').startsWith('⏳')) {
    await interaction.reply({ content: 'คำขอนี้ถูกตัดสินไปแล้ว', ephemeral: true });
    return;
  }
  await interaction.reply({
    content: approved ? 'รับคำสั่งแล้ว กำลังมอบ role และบันทึก whitelist…' : 'รับคำสั่งแล้ว กำลังบันทึกผล Not Verified…',
    ephemeral: true,
  });
  const userId = embedField(old, 'Discord user ID');
  const steamId = embedField(old, 'Steam ID');
  const steamName = embedField(old, 'Steam name');
  const member = await interaction.guild.members.fetch(userId).catch(() => null);
  if (!member) return interaction.editReply('ไม่พบสมาชิกใน Discord; ยังไม่ได้อัปเดตยศ');
  let notVerifiedRole = await verificationRole(interaction.guild, 'notVerified');
  notVerifiedRole ||= await interaction.guild.roles.create({ name: 'Not Verified', reason: 'Mirage verification status' });
  if (approved) {
    let role = await verificationRole(interaction.guild, 'verified');
    role ||= await interaction.guild.roles.create({ name: 'Verified', reason: 'Verification approved by an administrator' });
    if (member.roles.cache.has(notVerifiedRole.id)) await member.roles.remove(notVerifiedRole, 'Verification approved');
    await member.roles.add(role, `Verified; Steam ID: ${steamId}`);
    if (approvedWhitelistCache) approvedWhitelistCache.set(steamId, steamName);
  } else {
    const verifiedRole = await verificationRole(interaction.guild, 'verified');
    if (verifiedRole && member.roles.cache.has(verifiedRole.id))
      await member.roles.remove(verifiedRole, 'Verification was rejected');
    if (!member.roles.cache.has(notVerifiedRole.id))
      await member.roles.add(notVerifiedRole, 'Verification was rejected');
  }
  const statusText = approved ? '✅ Verified' : '❌ Not Verified';
  const updated = EmbedBuilder.from(old)
    .setColor(approved ? 0x35c46a : 0xd94b4b)
    .setFields(old.fields.map(field => field.name === 'Status'
      ? { name: 'Status', value: statusText, inline: field.inline }
      : field))
    .setTimestamp();
  await interaction.message.edit({ embeds: [updated], components: [] });
  await interaction.editReply(approved ? `อนุมัติ ${steamName} และเพิ่มเข้า whitelist แล้ว` : 'บันทึกผล Not Verified แล้ว');
}

let updateTimer;
async function refreshStatusEmbeds({ announceOpen = false, clearOpenImage = false } = {}) {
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
      if (announceOpen) {
        if (!fs.existsSync(serverOpenImage)) throw new Error('server_open_image_missing');
        const announcement = new EmbedBuilder()
          .setImage('attachment://server-open.jpeg')
          .setFooter({ text: serverOpenImageMarker });
        const imageMessage = await channel.send({
          embeds: [announcement],
          files: [new AttachmentBuilder(serverOpenImage, { name: 'server-open.jpeg' })],
        });
        saveSetting(guild.id, 'serverOpenAnnouncement', imageMessage.id);
      }
      if (clearOpenImage) {
        const previousImageId = configured(guild.id, 'serverOpenAnnouncement');
        const previousImage = previousImageId ? await channel.messages.fetch(previousImageId).catch(() => null) : null;
        if (previousImage) await previousImage.delete();
        const recent = await channel.messages.fetch({ limit: 50 });
        for (const message of recent.values()) {
          const markedAnnouncement = message.embeds.some(embed => embed.footer?.text === serverOpenImageMarker);
          const legacyImage = [...message.attachments.values()].some(file => file.name === 'server-open.jpeg');
          if (message.author.id === client.user.id && message.id !== previousImageId && (markedAnnouncement || legacyImage)) {
            await message.delete();
          }
        }
        saveSetting(guild.id, 'serverOpenAnnouncement', null);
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
    else if (interaction.isButton() && interaction.customId === 'mirage:verify-approve') await handleVerificationDecision(interaction, true);
    else if (interaction.isButton() && interaction.customId === 'mirage:verify-reject') await handleVerificationDecision(interaction, false);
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

// Apply the configured pending role only when a member joins; this is event-driven
// and avoids repeatedly scanning the whole guild on Render.
client.on(Events.GuildMemberAdd, async member => {
  try {
    const role = await verificationRole(member.guild, 'notVerified');
    if (!role) {
      console.error(`Not Verified role is not configured for guild ${member.guild.id}; run /setup verify`);
      return;
    }
    await member.roles.add(role, 'Mirage: member has not completed verification');
  } catch (error) {
    console.error(`Could not assign Not Verified role to ${member.user.tag}:`, error.message);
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
