import "server-only";

import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import type { ZodTypeAny } from "zod";
import type { ResponseInput } from "openai/resources/responses/responses";

const DEFAULT_TEXT_MODEL = "gpt-5.2";
const DEFAULT_TRANSCRIBE_MODEL = "gpt-4o-mini-transcribe";
const DEFAULT_TTS_MODEL = "gpt-4o-mini-tts";
const DEFAULT_TTS_VOICE = "marin";
const MAX_TRANSCRIPTION_FILE_SIZE_BYTES = 25 * 1024 * 1024;

const DEFAULT_TTS_INSTRUCTIONS =
  "Speak in a warm, natural, encouraging, conversational tone.";

let openaiClient: OpenAI | null = null;

export class OpenAIConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpenAIConfigError";
  }
}

function getOpenAIClient(): OpenAI {
  const apiKey = process.env.OPENAI_API_KEY?.trim();

  if (!apiKey) {
    throw new OpenAIConfigError(
      "Missing OPENAI_API_KEY. Add it to your local environment before starting the app.",
    );
  }

  if (!openaiClient) {
    openaiClient = new OpenAI({ apiKey });
  }

  return openaiClient;
}

function getTextModel(): string {
  return process.env.OPENAI_TEXT_MODEL?.trim() || DEFAULT_TEXT_MODEL;
}

function getTranscribeModel(): string {
  return process.env.OPENAI_TRANSCRIBE_MODEL?.trim() || DEFAULT_TRANSCRIBE_MODEL;
}

function getTtsModel(): string {
  return process.env.OPENAI_TTS_MODEL?.trim() || DEFAULT_TTS_MODEL;
}

function getTtsVoice(): string {
  return process.env.OPENAI_TTS_VOICE?.trim() || DEFAULT_TTS_VOICE;
}

export function isOpenAIConfigError(error: unknown): error is OpenAIConfigError {
  return error instanceof OpenAIConfigError;
}

export async function parseStructuredResponse<TSchema extends ZodTypeAny>(args: {
  schema: TSchema;
  name: string;
  instructions: string;
  input: string | ResponseInput;
}) {
  const response = await getOpenAIClient().responses.parse({
    model: getTextModel(),
    instructions: args.instructions,
    input: args.input,
    text: {
      format: zodTextFormat(args.schema, args.name),
    },
  });

  const parsed = response.output_parsed;

  if (!parsed) {
    throw new Error("OpenAI returned an empty structured response.");
  }

  return parsed as z.infer<TSchema>;
}

export async function transcribeAudio(audioFile: File): Promise<string> {
  if (audioFile.size === 0) {
    throw new Error("Recorded audio was empty.");
  }

  if (audioFile.size > MAX_TRANSCRIPTION_FILE_SIZE_BYTES) {
    throw new Error("Audio files must be 25 MB or smaller.");
  }

  const transcription = await getOpenAIClient().audio.transcriptions.create({
    file: audioFile,
    model: getTranscribeModel(),
    response_format: "json",
  });

  const transcript = transcription.text?.trim();

  if (!transcript) {
    throw new Error("OpenAI returned an empty transcript.");
  }

  return transcript;
}

export async function synthesizeSpeech(text: string): Promise<{
  audioBase64?: string;
  audioMimeType?: string;
}> {
  const input = text.trim();

  if (!input) {
    return {};
  }

  const audioResponse = await getOpenAIClient().audio.speech.create({
    model: getTtsModel(),
    voice: getTtsVoice(),
    input,
    instructions: DEFAULT_TTS_INSTRUCTIONS,
    response_format: "mp3",
  });

  const buffer = Buffer.from(await audioResponse.arrayBuffer());

  return {
    audioBase64: buffer.toString("base64"),
    audioMimeType: "audio/mpeg",
  };
}
