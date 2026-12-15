import { createCipheriv, createHash, createHmac, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import path from "node:path";
import {
  generateWAMessageFromContent,
  getMediaKeys,
  prepareWAMessageMedia,
  proto,
} from "baileys";
import { BOT_EMOJI, BOT_NAME, TEMP_DIR } from "../config.js";
import { getRandomName } from "../utils/index.js";
import { addStickerMetadata } from "./sticker.js";

const execFileAsync = promisify(execFile);
const MAX_SECONDS = 10;
const MAX_STICKER_BYTES = 1_000_000;
const SIDECAR_CHUNK = 64 * 1024;
const SOUND_STICKER_BYTES = Symbol.for("raky-bot.sound-sticker.wrapper");

function varint(value) {
  const bytes = [];
  do {
    let byte = value % 128;
    value = Math.floor(value / 128);
    if (value) byte |= 0x80;
    bytes.push(byte);
  } while (value);
  return Buffer.from(bytes);
}

function lengthField(field, payload) {
  return Buffer.concat([varint(field * 8 + 2), varint(payload.length), payload]);
}

function buildSoundStickerWrapper(sticker, audio) {
  const stickerBytes = Buffer.concat([
    proto.Message.StickerMessage.encode(sticker).finish(),
    lengthField(26, proto.Message.AudioMessage.encode(audio).finish()),
  ]);
  const innerMessage = lengthField(26, stickerBytes);
  return lengthField(1, innerMessage);
}

let encoderInstalled = false;

function installSoundStickerEncoder() {
  if (encoderInstalled) return;

  const original = proto.Message.encode;
  const patched = function encode(message, writer) {
    const wrapper = message?.[SOUND_STICKER_BYTES];
    if (!wrapper) return original.call(proto.Message, message, writer);

    // Mantém stickerMessage no objeto entregue ao Baileys para ele reconhecer
    // o tipo de mídia, mas serializa o envelope especial do WhatsApp.
    const { stickerMessage: _stickerForBaileys, ...rest } = message;
    const output = original.call(proto.Message, rest, writer);
    output.uint32(134 * 8 + 2).bytes(wrapper);
    return output;
  };

  proto.Message.encode = patched;
  encoderInstalled = true;
}

async function createStreamingSidecar(audio, mediaKey, fileEncSha256) {
  const { iv, cipherKey, macKey } = await getMediaKeys(Buffer.from(mediaKey), "audio");
  if (!iv || !cipherKey || !macKey) {
    throw new Error("Não foi possível preparar a assinatura do áudio.");
  }

  const cipher = createCipheriv("aes-256-cbc", cipherKey, iv);
  const encrypted = Buffer.concat([cipher.update(audio), cipher.final()]);
  const mac = createHmac("sha256", macKey)
    .update(iv)
    .update(encrypted)
    .digest()
    .subarray(0, 10);
  const encryptedHash = createHash("sha256").update(encrypted).update(mac).digest();

  if (
    encryptedHash.length !== fileEncSha256.length ||
    !timingSafeEqual(encryptedHash, Buffer.from(fileEncSha256))
  ) {
    throw new Error("A validação do áudio enviado ao WhatsApp falhou.");
  }

  const sidecarParts = [];
  for (let offset = 0; offset < encrypted.length; offset += SIDECAR_CHUNK) {
    const previous =
      offset === 0 ? iv : encrypted.subarray(offset - 16, offset);
    const chunk = encrypted.subarray(offset, offset + SIDECAR_CHUNK);
    sidecarParts.push(
      createHmac("sha256", macKey)
        .update(previous)
        .update(chunk)
        .digest()
        .subarray(0, 10)
    );
  }

  return Buffer.concat(sidecarParts);
}

async function runFfmpeg(args, timeout = 120_000) {
  try {
    await execFileAsync(
      "ffmpeg",
      ["-hide_banner", "-loglevel", "error", "-y", ...args],
      { timeout, maxBuffer: 4 * 1024 * 1024 }
    );
  } catch (error) {
    const detail = error.stderr?.toString?.().trim();
    console.error("FFmpeg audio sticker:", detail || error.message);
    throw new Error(
      "Não consegui converter esse vídeo. O servidor precisa ter FFmpeg com suporte a libwebp_anim e libopus."
    );
  }
}

async function inspectVideo(videoPath) {
  let result;
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration:stream=codec_type",
        "-of",
        "json",
        videoPath,
      ],
      { timeout: 20_000, maxBuffer: 1024 * 1024 }
    );
    result = JSON.parse(stdout);
  } catch (error) {
    console.error("FFprobe audio sticker:", error.message);
    throw new Error("Não consegui analisar o vídeo. Tente enviar o arquivo novamente.");
  }

  const streams = result.streams || [];
  if (!streams.some((stream) => stream.codec_type === "video")) {
    throw new Error("O arquivo respondido não contém um vídeo válido.");
  }
  if (!streams.some((stream) => stream.codec_type === "audio")) {
    throw new Error("Esse vídeo não tem áudio. Envie um vídeo com som para usar /figaudio.");
  }

  const totalSeconds = Number(result.format?.duration);
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0.2) {
    throw new Error("O vídeo é curto demais para virar uma figurinha com som.");
  }

  return Math.min(MAX_SECONDS, totalSeconds);
}

async function convertVideo(videoPath, durationSeconds, stickerPath, audioPath) {
  const audioTask = runFfmpeg([
    "-i", videoPath,
    "-t", durationSeconds.toFixed(3),
    "-map", "0:a:0",
    "-vn", "-sn", "-dn",
    "-ac", "1",
    "-ar", "48000",
    "-af",
    `aresample=async=1:first_pts=0,afade=t=in:d=0.02,afade=t=out:st=${Math.max(0, durationSeconds - 0.12).toFixed(3)}:d=0.12`,
    "-c:a", "libopus",
    "-b:a", "64k",
    "-application", "audio",
    "-map_metadata", "-1",
    "-f", "ogg",
    audioPath,
  ], 60_000);

  const qualitySteps = [
    { fps: 12, quality: 55 },
    { fps: 10, quality: 45 },
    { fps: 8, quality: 35 },
    { fps: 6, quality: 25 },
    { fps: 5, quality: 18 },
  ];

  const stickerTask = (async () => {
    for (const step of qualitySteps) {
      await runFfmpeg([
        "-i", videoPath,
        "-t", durationSeconds.toFixed(3),
        "-map", "0:v:0",
        "-an", "-sn", "-dn",
        "-vf",
        `fps=${step.fps},scale=512:512:force_original_aspect_ratio=increase:flags=lanczos,crop=512:512,setsar=1`,
        "-c:v", "libwebp_anim",
        "-lossless", "0",
        "-quality", String(step.quality),
        "-compression_level", "4",
        "-loop", "0",
        "-f", "webp",
        stickerPath,
      ]);

      const stats = await fs.promises.stat(stickerPath);
      if (stats.size <= MAX_STICKER_BYTES) return;
    }

    throw new Error(
      "A animação ficou muito grande. Tente um vídeo com menos movimento ou mais curto."
    );
  })();

  const conversionResults = await Promise.allSettled([audioTask, stickerTask]);
  const failedConversion = conversionResults.find((result) => result.status === "rejected");
  if (failedConversion) throw failedConversion.reason;

  const audio = await fs.promises.readFile(audioPath);
  if (!audio.length) throw new Error("Não consegui extrair o áudio do vídeo.");
  return audio;
}

async function sendSoundSticker(socket, remoteJid, stickerBuffer, audioBuffer, durationSeconds, quoted) {
  if (!socket.user?.id || typeof socket.waUploadToServer !== "function") {
    throw new Error("A conexão do WhatsApp ainda não está pronta para enviar figurinhas.");
  }

  const uploadOptions = {
    upload: socket.waUploadToServer,
    mediaUploadTimeoutMs: 60_000,
  };

  const [visual, preparedAudio] = await Promise.all([
    prepareWAMessageMedia(
      {
        sticker: stickerBuffer,
        mimetype: "image/webp",
        isAnimated: true,
        width: 512,
        height: 512,
      },
      uploadOptions
    ),
    prepareWAMessageMedia(
      {
        audio: audioBuffer,
        mimetype: "audio/ogg; codecs=opus",
        seconds: Math.max(1, Math.ceil(durationSeconds)),
      },
      uploadOptions
    ),
  ]);

  if (!visual.stickerMessage || !preparedAudio.audioMessage) {
    throw new Error("Não consegui preparar as mídias da figurinha.");
  }

  const audioMessage = preparedAudio.audioMessage;
  if (!audioMessage.mediaKey || !audioMessage.fileEncSha256) {
    throw new Error("O WhatsApp não retornou os dados necessários para anexar o áudio.");
  }
  audioMessage.streamingSidecar = await createStreamingSidecar(
    audioBuffer,
    audioMessage.mediaKey,
    audioMessage.fileEncSha256
  );

  const generated = generateWAMessageFromContent(remoteJid, visual, {
    userJid: socket.user.id,
    quoted,
  });
  const content = generated.message;

  if (!content?.stickerMessage || !generated.key?.id) {
    throw new Error("Não consegui montar a mensagem da figurinha.");
  }

  content.stickerMessage.isAnimated = true;
  content[SOUND_STICKER_BYTES] = buildSoundStickerWrapper(
    content.stickerMessage,
    audioMessage
  );

  installSoundStickerEncoder();
  await socket.relayMessage(remoteJid, content, {
    messageId: generated.key.id,
  });
}

export async function createAudioSticker({
  socket,
  remoteJid,
  webMessage,
  downloadVideo,
}) {
  const videoPath = await downloadVideo(webMessage, getRandomName());
  if (!videoPath || !fs.existsSync(videoPath)) {
    throw new Error("Não consegui baixar o vídeo respondido.");
  }

  const stickerPath = path.resolve(TEMP_DIR, getRandomName("webp"));
  const audioPath = path.resolve(TEMP_DIR, getRandomName("ogg"));
  let metadataPath;

  try {
    const durationSeconds = await inspectVideo(videoPath);
    const audioBuffer = await convertVideo(
      videoPath,
      durationSeconds,
      stickerPath,
      audioPath
    );

    const username =
      webMessage.pushName || webMessage.notifyName || "Membro";
    metadataPath = await addStickerMetadata(
      await fs.promises.readFile(stickerPath),
      {
        username,
        botName: `${BOT_EMOJI} ${BOT_NAME}`,
      }
    );

    const stickerBuffer = await fs.promises.readFile(metadataPath);
    if (stickerBuffer.length > MAX_STICKER_BYTES) {
      throw new Error("A figurinha ficou maior que o limite de envio do WhatsApp. Tente um vídeo mais curto.");
    }

    await sendSoundSticker(
      socket,
      remoteJid,
      stickerBuffer,
      audioBuffer,
      durationSeconds,
      webMessage
    );
  } finally {
    for (const file of [videoPath, stickerPath, audioPath, metadataPath]) {
      if (file && fs.existsSync(file)) {
        try {
          fs.unlinkSync(file);
        } catch (error) {
          console.warn("Não consegui remover arquivo temporário:", error.message);
        }
      }
    }
  }
}
