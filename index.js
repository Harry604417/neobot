// index.js - Neobot Economy + Life (Fixed & cleaned)
// Required env (Replit Secrets): TOKEN, CLIENT_ID
// Optional env: ADMIN_ID, SERVER_ID (set ADMIN_ID to your Discord ID to allow /shutdown; SERVER_ID to register guild commands fast)
const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  SlashCommandBuilder
} = require("discord.js");
const fs = require("fs");
const path = require("path");

const express = require("express");
const app = express();

app.get("/", (req, res) => res.send("✅ Bot is alive!"));
app.listen(3000, () => console.log("🌐 Uptime server ready"));

// ===== CONFIG =====
const TOKEN = process.env.TOKEN || "";           // required
const CLIENT_ID = process.env.CLIENT_ID || "";   // required
const ADMIN_ID = process.env.ADMIN_ID || "YOUR_DISCORD_ID"; // replace with your ID or set in env
const SERVER_ID = process.env.SERVER_ID || "";   // optional: set to register commands to guild quickly

if (!TOKEN || !CLIENT_ID) {
  console.error("⚠️ TOKEN or CLIENT_ID missing. Add them to Replit Secrets (TOKEN & CLIENT_ID).");
  process.exit(1);
}

// ===== DATA FILE HELPERS =====
const DATA_FILE = path.join(__dirname, "players.json");
if (!fs.existsSync(DATA_FILE)) {
  try { fs.writeFileSync(DATA_FILE, "{}", "utf8"); } catch (e) { console.error("Failed to create players.json:", e); process.exit(1); }
}
function readData() {
  try {
    const raw = fs.readFileSync(DATA_FILE, "utf8");
    return raw.trim() ? JSON.parse(raw) : {};
  } catch (e) {
    console.error("Error reading players.json — resetting file to {}. Error:", e);
    try { fs.writeFileSync(DATA_FILE, "{}", "utf8"); } catch (e2) { console.error("Unable to reset players.json:", e2); }
    return {};
  }
}
function writeData(d) {
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(d, null, 2), "utf8"); }
  catch (e) { console.error("Error writing players.json:", e); }
}

// ===== HELPERS =====
const clamp = (v, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, Math.round(v)));
const formatNumber = n => Number(n || 0).toLocaleString();

// MARKET (well-formed)
const MARKET = {
  bread: { key: "bread", name: "Bread", price: 50, effect: { energyPct: 10, happiness: 5 } },
  energy_drink: { key: "energy_drink", name: "Energy Drink", price: 150, effect: { energyPct: 50, happiness: -5 } },
  gadget: { key: "gadget", name: "Gadget", price: 1000, effect: { happiness: 15, social: 10 } }
};

const LOAN_HOURLY_RATE = 0.02;
const PENDING_TIMEOUT = 5 * 60 * 1000; // 5 minutes

// ===== CLIENT =====
const client = new Client({ intents: [GatewayIntentBits.Guilds] });

// ===== DATA MODEL HELPERS =====
function ensureUser(data, id) {
  if (!data[id]) {
    data[id] = {
      balance: 0,
      bank: 0,
      energy: 100,
      happiness: 100,
      social: 100,
      day: 1,
      lastDaily: 0,
      inventory: {},
      hasGadget: false,
      hasCreditCard: false,
      loans: [],
      loanCounter: 0,
      hourlyLastProcessed: 0,
      pendingAction: null // { type: 'borrow'|'repay', timestamp }
    };
  }
  return data[id];
}

function processHourlyForUser(user) {
  const now = Date.now();
  const last = user.hourlyLastProcessed || 0;
  const hours = Math.floor((now - last) / 3600000);
  if (hours <= 0) return;
  for (let i = 0; i < hours; i++) {
    if (user.hasCreditCard) user.balance = Math.max(0, user.balance - 100);
    for (let loan of user.loans) {
      if (!loan || loan.remaining <= 0) continue;
      const pay = Math.min(user.balance, Math.ceil(loan.originalAmount * LOAN_HOURLY_RATE));
      if (pay > 0) {
        user.balance -= pay;
        loan.remaining = Math.max(0, loan.remaining - pay);
      }
    }
  }
  user.hourlyLastProcessed = now;
}

async function safeReply(interaction, content, opts = {}) {
  try {
    if (!interaction) return;
    if (!interaction.replied && !interaction.deferred) return await interaction.reply(Object.assign({ content }, opts));
    return await interaction.followUp(Object.assign({ content }, opts));
  } catch (e) {
    console.error("safeReply error:", e);
  }
}

// ===== COMMANDS =====
const cmdList = [
  new SlashCommandBuilder().setName("ping").setDescription("Check bot status"),
  new SlashCommandBuilder().setName("balance").setDescription("Show pocket & bank balance"),
  new SlashCommandBuilder().setName("life").setDescription("Show your life status"),
  new SlashCommandBuilder().setName("work").setDescription("Work to earn money"),
  new SlashCommandBuilder().setName("daily").setDescription("Claim daily reward"),
  new SlashCommandBuilder().setName("market").setDescription("Show market items"),
  new SlashCommandBuilder().setName("inventory").setDescription("Show inventory"),
  new SlashCommandBuilder().setName("sell").setDescription("Sell item from inventory"),
  new SlashCommandBuilder().setName("bank").setDescription("Open bank menu"),
  new SlashCommandBuilder().setName("borrow").setDescription("Borrow money (use after Borrow in /bank)").addIntegerOption(o => o.setName("amount").setDescription("Amount to borrow").setRequired(true)),
  new SlashCommandBuilder().setName("repay").setDescription("Repay loan (use after Repay in /bank)").addIntegerOption(o => o.setName("amount").setDescription("Amount to repay").setRequired(true)),
  new SlashCommandBuilder().setName("shutdown").setDescription("Shutdown bot (Admin only)")
].map(c => c.toJSON());

const rest = new REST({ version: "10" }).setToken(TOKEN);

(async () => {
  try {
    console.log("🔁 Registering commands...");
    if (SERVER_ID) {
      await rest.put(Routes.applicationGuildCommands(CLIENT_ID, SERVER_ID), { body: cmdList });
      console.log("✅ Commands registered to guild:", SERVER_ID);
    } else {
      await rest.put(Routes.applicationCommands(CLIENT_ID), { body: cmdList });
      console.log("✅ Commands registered globally (may take up to 1 hour to appear).");
    }
  } catch (err) {
    console.error("Command registration error:", err && err.toString ? err.toString() : err);
  }
})();

// ===== INTERACTIONS =====
client.on("interactionCreate", async interaction => {
  try {
    // ensure interaction is valid type early
    if (interaction.isChatInputCommand && interaction.isChatInputCommand && typeof interaction.isChatInputCommand === "function") {
      // handled below
    }

    const data = readData();
    const uid = interaction.user?.id;
    if (!uid) return; // safety
    ensureUser(data, uid);
    const user = data[uid];
    processHourlyForUser(user);
    const save = () => writeData(data);

    // Slash commands
    if (typeof interaction.isChatInputCommand === "function" && interaction.isChatInputCommand()) {
      const name = interaction.commandName;

      if (name === "ping") return await safeReply(interaction, "🏓 Pong!");

      if (name === "balance") {
        return await safeReply(interaction, `💰 Pocket: **${formatNumber(user.balance)}**\n🏦 Bank: **${formatNumber(user.bank)}**`);
      }

      if (name === "life") {
        const loans = user.loans.filter(l => l.remaining > 0);
        const loanText = loans.length ? loans.map(l => `Loan#${l.id}: ${formatNumber(l.remaining)}`).join("\n") : "No active loans.";
        const inv = Object.keys(user.inventory).length ? Object.entries(user.inventory).map(([k, v]) => `${k} x${v}`).join(", ") : "Empty";
        return await safeReply(interaction, `📅 Day: ${user.day}\n⚡ Energy: ${user.energy}%\n😊 Happiness: ${user.happiness}%\n🧍 Social: ${user.social}%\n💳 Credit Card: ${user.hasCreditCard ? "Yes" : "No"}\n${loanText}`);
      }

      if (name === "work") {
        if (user.energy <= 0) return await safeReply(interaction, "😴 You're too tired to work.");
        const earn = Math.floor(Math.random() * 200) + 101;
        user.balance += earn;
        user.energy = clamp(user.energy - 10);
        user.happiness = clamp(user.happiness - 5);
        save();
        return await safeReply(interaction, `💼 You earned **${earn}** coins!\n⚡ Energy now: ${user.energy}%`);
      }

      if (name === "daily") {
        const now = Date.now();
        if (now - (user.lastDaily || 0) < 86400000) return await safeReply(interaction, "⏳ You already claimed daily. Try again in 24h.");
        user.balance += 500;
        user.day = (user.day || 1) + 1;
        user.lastDaily = now;
        save();
        return await safeReply(interaction, `🎁 Daily claimed! +500 coins. Day: **${user.day}**`);
      }

      if (name === "market") {
        const embed = new EmbedBuilder().setTitle("🛒 Market").setDescription("Buy items with buttons below")
          .addFields(
            { name: "Bread", value: "50 💰 | +10% Energy, +5 Happiness" },
            { name: "Energy Drink", value: "150 💰 | +50% Energy, -5 Happiness" },
            { name: "Gadget", value: "1000 💰 | Unlock bank features, +15 Happiness, +10 Social" }
          );
        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId("buy_bread").setLabel("🍞 Bread").setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId("buy_energy_drink").setLabel("⚡ Energy Drink").setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId("buy_gadget").setLabel("📱 Gadget").setStyle(ButtonStyle.Success)
        );
        return await interaction.reply({ embeds: [embed], components: [row] });
      }

      if (name === "inventory") {
        const invItems = Object.entries(user.inventory).filter(([_, v]) => v > 0);
        if (!invItems.length) return await safeReply(interaction, "📦 Your inventory is empty.");
        const lines = invItems.map(([k, v]) => `- ${MARKET[k] ? MARKET[k].name : k} x${v}`);
        if (user.hasCreditCard) lines.push("- Credit Card (active)");
        return await safeReply(interaction, `📦 Inventory:\n${lines.join("\n")}`);
      }

      if (name === "sell") {
        const invItems = Object.entries(user.inventory).filter(([_, v]) => v > 0);
        if (!invItems.length) return await safeReply(interaction, "📦 You have no items to sell.");
        const row = new ActionRowBuilder();
        let added = 0;
        for (let [k, v] of invItems) {
          if (added >= 5) break;
          row.addComponents(new ButtonBuilder().setCustomId(`sell_${k}`).setLabel(`${k} x${v}`).setStyle(ButtonStyle.Danger));
          added++;
        }
        return await interaction.reply({ content: "Select item to sell:", components: [row] });
      }

      if (name === "bank") {
        if (!user.hasGadget) return await safeReply(interaction, "🔒 Bank locked! Buy a Gadget from the market first.");
        const embed = new EmbedBuilder().setTitle("🏦 Bank Menu").setDescription("Choose an action:");
        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId("bank_deposit").setLabel("💵 Deposit").setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId("bank_withdraw").setLabel("💸 Withdraw").setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId("bank_borrow").setLabel("📈 Borrow").setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId("bank_repay").setLabel("💰 Repay").setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId("bank_loans").setLabel("📜 Loans").setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId("bank_creditcard").setLabel("💳 Credit Card").setStyle(ButtonStyle.Secondary)
        );
        return await interaction.reply({ embeds: [embed], components: [row] });
      }

      if (name === "borrow") {
        const opts = interaction.options;
        const amt = opts ? opts.getInteger("amount") : null;
        if (!user.pendingAction || user.pendingAction.type !== "borrow" || Date.now() - user.pendingAction.timestamp > PENDING_TIMEOUT) {
          return await safeReply(interaction, "⚠️ Click Borrow in /bank first (then use /borrow within 5 minutes).", { ephemeral: true });
        }
        if (!Number.isInteger(amt) || amt <= 0) return await safeReply(interaction, "Enter a valid positive integer amount.");
        user.loanCounter = (user.loanCounter || 0) + 1;
        const loan = { id: user.loanCounter, originalAmount: amt, remaining: amt, takenAt: Date.now() };
        user.loans.push(loan);
        user.balance += amt;
        user.social = clamp(user.social - 10);
        user.pendingAction = null;
        save();
        return await safeReply(interaction, `✅ Borrowed ${formatNumber(amt)} coins. Loan#${loan.id} created.`);
      }

      if (name === "repay") {
        const opts = interaction.options;
        const amt = opts ? opts.getInteger("amount") : null;
        if (!user.pendingAction || user.pendingAction.type !== "repay" || Date.now() - user.pendingAction.timestamp > PENDING_TIMEOUT) {
          return await safeReply(interaction, "⚠️ Click Repay in /bank first (then use /repay within 5 minutes).", { ephemeral: true });
        }
        if (!Number.isInteger(amt) || amt <= 0) return await safeReply(interaction, "Enter a valid positive integer amount.");
        const loan = user.loans.find(l => l.remaining > 0);
        if (!loan) { user.pendingAction = null; save(); return await safeReply(interaction, "You have no active loans."); }
        const pay = Math.min(amt, user.balance, loan.remaining);
        if (pay <= 0) return await safeReply(interaction, "Not enough pocket money to repay.");
        user.balance -= pay;
        loan.remaining = Math.max(0, loan.remaining - pay);
        user.pendingAction = null;
        save();
        return await safeReply(interaction, `✅ You paid ${formatNumber(pay)}. Remaining Loan#${loan.id}: ${formatNumber(loan.remaining)}.`);
      }

      if (name === "shutdown") {
        if (interaction.user.id !== ADMIN_ID) return await safeReply(interaction, "⚠️ You are not allowed to use this command.", { ephemeral: true });
        await safeReply(interaction, "🛑 Shutting down...");
        setTimeout(() => process.exit(0), 700);
        return;
      }
    }

    // Button interactions
    if (typeof interaction.isButton === "function" && interaction.isButton()) {
      const dataBtn = readData();
      const uidBtn = interaction.user.id;
      ensureUser(dataBtn, uidBtn);
      const userBtn = dataBtn[uidBtn];
      const saveBtn = () => writeData(dataBtn);
      const id = interaction.customId;

      // BUY
      if (id.startsWith("buy_")) {
        const key = id.replace(/^buy_/, "");
        const item = MARKET[key];
        if (!item) return await safeReply(interaction, "Item not found.");
        if (item.price > 0 && userBtn.balance < item.price) return await safeReply(interaction, "Not enough money.");
        if (item.price > 0) userBtn.balance -= item.price;
        userBtn.inventory[key] = (userBtn.inventory[key] || 0) + 1;
        if (key === "bread") { userBtn.energy = clamp(userBtn.energy + 10); userBtn.happiness = clamp(userBtn.happiness + 5); }
        else if (key === "energy_drink") { userBtn.energy = clamp(userBtn.energy + 50); userBtn.happiness = clamp(userBtn.happiness - 5); }
        else if (key === "gadget") { userBtn.hasGadget = true; userBtn.happiness = clamp(userBtn.happiness + 15); userBtn.social = clamp(userBtn.social + 10); }
        saveBtn();
        return await safeReply(interaction, `✅ Bought ${item.name}!`);
      }

      // SELL
      if (id.startsWith("sell_")) {
        const key = id.replace(/^sell_/, "");
        const item = MARKET[key] || { price: 0, name: key };
        if (!userBtn.inventory[key] || userBtn.inventory[key] <= 0) return await safeReply(interaction, "You don't have that item.");
        userBtn.inventory[key] -= 1;
        userBtn.balance += Math.round(item.price * 0.9);
        saveBtn();
        return await safeReply(interaction, `💰 Sold ${item.name} for ${Math.round(item.price * 0.9)} coins.`);
      }

      // BANK
      if (id.startsWith("bank_")) {
        const action = id.replace(/^bank_/, "");
        if (action === "borrow") { userBtn.pendingAction = { type: "borrow", timestamp: Date.now() }; saveBtn(); return await safeReply(interaction, "📤 Borrow selected — run /borrow <amount> within 5 minutes."); }
        if (action === "repay") { userBtn.pendingAction = { type: "repay", timestamp: Date.now() }; saveBtn(); return await safeReply(interaction, "💳 Repay selected — run /repay <amount> within 5 minutes."); }
        if (action === "loans") { const loans = userBtn.loans.filter(l => l.remaining > 0); if (!loans.length) return await safeReply(interaction, "✅ You have no active loans."); return await safeReply(interaction, `📜 Active Loans:\n${loans.map(l => `Loan#${l.id}: Remaining ${formatNumber(l.remaining)}`).join("\n")}`); }
        if (action === "creditcard") { if (userBtn.hasCreditCard) return await safeReply(interaction, "⚠️ Already have credit card."); userBtn.hasCreditCard = true; userBtn.balance += 5000; userBtn.happiness = clamp(userBtn.happiness - 70); userBtn.social = clamp(userBtn.social - 20); saveBtn(); return await safeReply(interaction, "💳 Credit Card activated (+5000). Costs 100/hour."); }
        if (action === "deposit" || action === "withdraw") { return await safeReply(interaction, "Deposit/Withdraw currently handled through commands; modal support may be added later."); }
      }
    }

  } catch (err) {
    console.error("Interaction handler error:", err);
    try { if (interaction && !interaction.replied) await interaction.reply({ content: "⚠️ Error occurred.", ephemeral: true }); } catch (e) {}
  }
});

// ===== HOURLY PROCESS =====
setInterval(() => {
  const data = readData();
  for (const uid in data) {
    try { processHourlyForUser(data[uid]); } catch (e) { console.error("Hourly error for", uid, e); }
  }
  writeData(data);
}, 60 * 1000);

// ===== ERROR HANDLERS =====
process.on("unhandledRejection", (reason) => console.error("Unhandled Rejection:", reason));
process.on("uncaughtException", (err) => console.error("Uncaught Exception:", err));
client.on("error", (err) => console.error("Discord Client Error:", err));
client.on("shardError", (err) => console.error("Shard Error:", err));

// ===== START =====
client.once("ready", () => console.log(`✅ Logged in as ${client.user.tag}`));
client.login(TOKEN).catch(err => console.error("Login failed:", err && err.toString ? err.toString() : err));