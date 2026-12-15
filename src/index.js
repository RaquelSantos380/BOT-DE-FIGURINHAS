import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  downloadContentFromMessage
} from "baileys";
import pino from "pino";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { createSticker } from "./services/sticker.js";
import { createAudioSticker } from "./services/audioSticker.js";
import { TEMP_DIR } from "./config.js";
import { getRandomName, onlyNumbers } from "./utils/index.js";

const execFileAsync = promisify(execFile);
const AUTH_DIR = path.resolve("assets","auth","baileys");
await fs.promises.mkdir(TEMP_DIR,{recursive:true});
await fs.promises.mkdir(AUTH_DIR,{recursive:true});

function unwrapMessage(message) {
  let current = message;
  while (current) {
    if (current.imageMessage || current.videoMessage) return current;
    if (current.viewOnceMessage?.message) { current = current.viewOnceMessage.message; continue; }
    if (current.viewOnceMessageV2?.message) { current = current.viewOnceMessageV2.message; continue; }
    break;
  }
  return current || {};
}
function getMedia(message) {
  const direct = unwrapMessage(message.message || {});
  if (direct.imageMessage) return { type:"image", content:direct.imageMessage };
  if (direct.videoMessage) return { type:"video", content:direct.videoMessage };
  const quoted = unwrapMessage(message.message?.extendedTextMessage?.contextInfo?.quotedMessage || {});
  if (quoted.imageMessage) return { type:"image", content:quoted.imageMessage };
  if (quoted.videoMessage) return { type:"video", content:quoted.videoMessage };
  return null;
}
async function downloadMedia(content,type,extension) {
  const stream = await downloadContentFromMessage(content,type);
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const file = path.join(TEMP_DIR,getRandomName(extension));
  await fs.promises.writeFile(file,Buffer.concat(chunks));
  return file;
}
async function downloadVideo(webMessage) {
  const media = getMedia(webMessage);
  if (!media || media.type !== "video") throw new Error("Responda a um vídeo.");
  return downloadMedia(media.content,"video","mp4");
}
async function sendError(socket,jid,message) {
  await socket.sendMessage(jid,{text:`❌ ${message}`});
}
async function handleMessage(socket,msg) {
  if (!msg?.message || msg.key.fromMe || msg.key.remoteJid === "status@broadcast") return;
  const jid = msg.key.remoteJid;
  const text = msg.message.conversation || msg.message.extendedTextMessage?.text || msg.message.imageMessage?.caption || msg.message.videoMessage?.caption || "";
  const command = text.trim().split(/\\s+/)[0].toLowerCase();
  if (command !== "/s" && command !== "/figaudio") return;

  const media = getMedia(msg);
  const username = msg.pushName || "WhatsApp";

  try {
    if (command === "/s") {
      if (!media) {
        await sendError(socket,jid,"Use /s respondendo a uma imagem ou vídeo, ou envie o comando como legenda da mídia.");
        return;
      }
      if (media.type === "video" && Number(media.content.seconds || 0) > 10) {
        await sendError(socket,jid,"O vídeo precisa ter até 10 segundos.");
        return;
      }
      await socket.sendMessage(jid,{react:{text:"⏳",key:msg.key}});
      const buffer = await (async()=>{
        const file=await downloadMedia(media.content,media.type,media.type==="video"?"mp4":"img");
        try { return await fs.promises.readFile(file); }
        finally { await fs.promises.rm(file,{force:true}); }
      })();
      const sticker = await createSticker({mediaBuffer:buffer,mediaType:media.type,username});
      await socket.sendMessage(jid,{sticker},{quoted:msg});
      await socket.sendMessage(jid,{react:{text:"✅",key:msg.key}});
      return;
    }

    if (!media || media.type !== "video") {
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
    if (connection==="open") console.log("✅ Raky Figurinhas conectado. Comandos: /s e /figaudio");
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
    if (!/^55\\d{10,11}$/.test(normalized)) throw new Error("WHATSAPP_PHONE_NUMBER inválido. Use país + DDD + número, somente dígitos.");
    await new Promise(resolve=>setTimeout(resolve,2500));
    const code=await socket.requestPairingCode(normalized);
    console.log("🔐 Código de pareamento:",code.match(/.{1,4}/g)?.join("-") || code);
  }
}
start().catch(error=>{console.error("Erro ao iniciar:",error);process.exit(1);});
