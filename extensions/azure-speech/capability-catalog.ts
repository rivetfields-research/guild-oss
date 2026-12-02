import type { PluginCapabilityCatalog } from "openclaw/plugin-sdk/plugin-entry";
import { buildAzureRealtimeTranscriptionProvider } from "./realtime-transcription-provider.js";
import { buildAzureSpeechProvider } from "./speech-provider.js";

export default {
  speechProviders: [buildAzureSpeechProvider()],
  realtimeTranscriptionProviders: [buildAzureRealtimeTranscriptionProvider()],
} satisfies PluginCapabilityCatalog;
