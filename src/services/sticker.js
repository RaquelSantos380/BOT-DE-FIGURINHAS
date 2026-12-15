import { execFile } from "node:child_process";
import { promisify } from "node:util";
import webp from "node-webpmux";
import fs from "node:fs";
import path from "node:path";
import { BOT_EMOJI, BOT_NAME, TEMP_DIR } from "../config.js";
import { getRandomName, getRandomNumber } from "../utils/index.js";

const execFileAsync = promisify(execFile);

export async function addStickerMetadata(media, metadata) {
  await fs.promises.mkdir(TEMP_DIR, { recursive: true });
  const input = path.join(TEMP_DIR, getRandomName("webp"));
  const output = path.join(TEMP_DIR, getRandomName("webp"));
  const img = new webp.Image();
  const json = {
    "sticker-pack-id": String(getRandomNumber(10000, 99999)),
    "sticker-pack-name": metadata.username || "WhatsApp",
    "sticker-pack-publisher": metadata.botName || `${BOT_EMOJI} ${BOT_NAME}`,
    emojis: [""]
  };
  const exifAttr = Buffer.from([0x49,0x49,0x2a,0,8,0,0,0,1,0,0x41,0x57,7,0,0,0,0,0,0x16,0,0,0]);
  const jsonBuff = Buffer.from(JSON.stringify(json));
  const exif = Buffer.concat([exifAttr,jsonBuff]);
  exif.writeUIntLE(jsonBuff.length,14,4);
  try {
    await fs.promises.writeFile(input, media);
    await img.load(input);
    img.exif = exif;
    await img.save(output);
    return output;
  } catch (e) {
    await fs.promises.rm(output,{force:true});
    throw e;
  } finally {
    await fs.promises.rm(input,{force:true});
  }
}

export async function createSticker({ mediaBuffer, mediaType, username }) {
  await fs.promises.mkdir(TEMP_DIR,{recursive:true});
  const input = path.join(TEMP_DIR,getRandomName(mediaType === "video" ? "mp4" : "img"));
  const output = path.join(TEMP_DIR,getRandomName("webp"));
  let finalPath;
  try {
    await fs.promises.writeFile(input,mediaBuffer);
    if (mediaType === "video") {
      await execFileAsync("ffmpeg",["-hide_banner","-loglevel","error","-y","-i",input,"-t","10","-vf","fps=15,scale=350:350:force_original_aspect_ratio=decrease","-c:v","libwebp_anim","-loop","0","-an",output],{timeout:90000});
    } else {
      await execFileAsync("ffmpeg",["-hide_banner","-loglevel","error","-y","-i",input,"-vf","scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2","-f","webp","-quality","90",output],{timeout:60000});
    }
    finalPath = await addStickerMetadata(await fs.promises.readFile(output),{username,botName:`${BOT_EMOJI} ${BOT_NAME}`});
    return await fs.promises.readFile(finalPath);
  } finally {
    for (const f of [input,output,finalPath]) if (f) await fs.promises.rm(f,{force:true}).catch(()=>{});
  }
}