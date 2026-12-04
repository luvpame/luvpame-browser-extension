import type { TargetLanguage } from "./shared";

export const PROMPT_VERSION = "pfml3-v2";
export const TRANSLATION_STOP = ["<|plamo:tag|>", "<|plamo:bos|>"];
export const translationPrompt = (text: string, target: TargetLanguage): string =>
  "<|plamo:tag|>dataset<|plamo:msg|>translation" +
  "<|plamo:tag|>input<|plamo:key|>lang<|plamo:val|>en<|plamo:msg|>" +
  text.replaceAll("<|", "<\u200b|") +
  "<|plamo:tag|>output<|plamo:key|>lang<|plamo:val|>" +
  target +
  "<|plamo:msg|>";
