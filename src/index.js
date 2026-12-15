import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  downloadContentFromMessage,
} from "baileys";
import pino from "pino";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { createAudioSticker } from "./services/audioSticker.js";
import { TEMP_DIR } from "./config.js";
import { getRandomName, onlyNumbers } from "./utils/index.js";

// Render Web Service exige uma porta HTTP aberta. Este endpoint simples
// serve apenas como health check; a conexão do WhatsApp continua independente.
const PORT = Number(process.env.PORT || 3000);
const httpServer = createServer((req, res) => {
  if (req.url === "/health" || req.url === "/") {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("Raky Figurinhas online");
    return;
  }
  res.writeHead(404);
  res.end("Not found");
});
httpServer.listen(PORT, "0.0.0.0", () => {
  console.log(`🌐 Health check HTTP ativo na porta ${PORT}`);
});

const AUTH_DIR = path.resolve("assets","auth","baileys");
await fs.promises.mkdir(TEMP_DIR,{recursive:true});
await fs.promises.mkdir(AUTH_DIR,{recursive:true});

function getQuotedVideo(message) {
  let current = message?.message?.extendedTextMessage?.contextInfo?.quotedMessage || {};
  while (current) {
    if (current.videoMessage) return current.videoMessage;
    if (current.viewOnceMessage?.message) { current = current.viewOnceMessage.message; continue; }
    if (current.viewOnceMessageV2?.message) { current = current.viewOnceMessageV2.message; continue; }
    break;
  }
  return null;
}
async function downloadVideo(webMessage) {
  const content = getQuotedVideo(webMessage);
  if (!content) throw new Error("Responda a um vídeo com áudio.");
  return downloadMedia(content,"video","mp4");
}
async function downloadMedia(content,type,extension) {
  const stream = await downloadContentFromMessage(content,type);
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const file = path.join(TEMP_DIR,getRandomName(extension));
  await fs.promises.writeFile(file,Buffer.concat(chunks));
  return file;
}
async function sendError(socket,jid,message) {
  await socket.sendMessage(jid,{text:`❌ ${message}`});
}
async function handleMessage(socket,msg) {
  if (!msg?.message || msg.key.fromMe || msg.key.remoteJid === "status@broadcast") return;

  const jid = msg.key.remoteJid;
  // O bot só processa grupos explicitamente autorizados. Lista separada por vírgulas.
  const allowedGroups = (process.env.ALLOWED_GROUPS || "")
    .split(",").map((value) => value.trim()).filter(Boolean);
  if (!jid?.endsWith("@g.us") || !allowedGroups.includes(jid)) return;

  const text = msg.message.conversation || msg.message.extendedTextMessage?.text || "";
  const command = text.trim().split(/\s+/)[0].toLowerCase();
  if (command !== "/figaudio") return;

  try {
    const quotedVideo = getQuotedVideo(msg);
    if (!quotedVideo) {
      await sendError(socket,jid,"Responda a um vídeo com áudio de até 10 segundos usando /figaudio.");
      return;
    }
    await socket.sendMessage(jid,{react:{text:"⏳",key:msg.key}});
    await createAudioSticker({
      socket,
      remoteJid:jid,
      webMessage:msg,
      downloadVideo
    });
    await socket.sendMessage(jid,{react:{text:"✅",key:msg.key}});
  } catch (error) {
    console.error("Falha no comando:",error);
    await sendError(socket,jid,error.message || "Não consegui criar a figurinha.");
  }
}

let reconnecting = false;
async function start() {
  const {state,saveCreds}=await useMultiFileAuthState(AUTH_DIR);
  const {version}=await fetchLatestBaileysVersion();
  const socket=makeWASocket({
    version,
    auth:state,
    logger:pino({level:"silent"}),
    printQRInTerminal:false,
    syncFullHistory:false,
    markOnlineOnConnect:false,
    keepAliveIntervalMs:30000
  });
  socket.ev.on("creds.update",saveCreds);
  socket.ev.on("messages.upsert",async ({messages})=>{
    for (const msg of messages) await handleMessage(socket,msg);
  });
  socket.ev.on("connection.update",async ({connection,lastDisconnect})=>{
    if (connection==="connecting") console.log("Conectando ao WhatsApp...");
    if (connection==="open") console.log("✅ Raky Figurinhas conectado. Comando: /figaudio. Grupos autorizados:", (process.env.ALLOWED_GROUPS || "").split(",").filter(Boolean).length);
    if (connection==="close" && !reconnecting) {
      const code=lastDisconnect?.error?.output?.statusCode;
      if (code===DisconnectReason.loggedOut) {
        console.error("WhatsApp desconectado. Apague a sessão do serviço para parear novamente.");
        return;
      }
      reconnecting=true;
      setTimeout(()=>{reconnecting=false;start().catch(console.error);},5000);
    }
  });

  if (!state.creds.registered) {
    const raw=process.env.WHATSAPP_PHONE_NUMBER || "";
    const phone=onlyNumbers(raw);
    if (!phone) {
      console.error("Configure WHATSAPP_PHONE_NUMBER nas variáveis do Render.");
      return;
    }
    const normalized=phone.startsWith("55")?phone:`55${phone}`;
    if (!/^55\d{10,11}$/.test(normalized)) throw new Error("WHATSAPP_PHONE_NUMBER inválido. Use país + DDD + número, somente dígitos.");
    await new Promise(resolve=>setTimeout(resolve,2500));
    const code=await socket.requestPairingCode(normalized);
    console.log("🔐 Código de pareamento:",code.match(/.{1,4}/g)?.join("-") || code);
  }
}
start().catch(error=>{console.error("Erro ao iniciar:",error);process.exit(1);});
