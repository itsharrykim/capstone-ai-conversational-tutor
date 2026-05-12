"use client"

import { useEffect, useRef, useState } from "react"
import { getPreferredAudioMimeType } from "@/lib/audio"

type VoiceRecorderProps = {
  disabled?: boolean
  onVoiceReady: (file: File) => Promise<void>
  onStatusChange?: (status: string) => void
  onError?: (message: string | null) => void
}

export function VoiceRecorder({
  disabled = false,
  onVoiceReady,
  onStatusChange,
  onError,
}: VoiceRecorderProps) {
  const [isRecording, setIsRecording] = useState(false)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<Blob[]>([])

  useEffect(() => {
    return () => {
      if (mediaRecorderRef.current?.state === "recording") {
        mediaRecorderRef.current.stop()
      }

      streamRef.current?.getTracks().forEach((track) => track.stop())
    }
  }, [])

  async function startRecording() {
    if (disabled || isRecording) {
      return
    }

    onError?.(null)

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const mimeType = getPreferredAudioMimeType()
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream)

      streamRef.current = stream
      mediaRecorderRef.current = recorder
      chunksRef.current = []

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          chunksRef.current.push(event.data)
        }
      }

      recorder.onerror = () => {
        onError?.("Recording failed.")
        onStatusChange?.("error")
      }

      recorder.onstop = async () => {
        setIsRecording(false)

        const outputType = recorder.mimeType || mimeType || "audio/webm"
        const blob = new Blob(chunksRef.current, {
          type: outputType,
        })

        stream.getTracks().forEach((track) => track.stop())
        streamRef.current = null
        mediaRecorderRef.current = null

        if (blob.size === 0) {
          onError?.("No audio was captured.")
          onStatusChange?.("error")
          return
        }

        const extension = outputType.includes("mp4") ? "m4a" : "webm"
        const file = new File([blob], `voice-note-${Date.now()}.${extension}`, {
          type: outputType,
        })

        try {
          await onVoiceReady(file)
        } catch (error) {
          onError?.(
            error instanceof Error ? error.message : "Voice upload failed.",
          )
        }
      }

      recorder.start()
      setIsRecording(true)
      onStatusChange?.("recording")
    } catch (error) {
      const message =
        error instanceof DOMException &&
        (error.name === "NotAllowedError" || error.name === "SecurityError")
          ? "Microphone permission was denied."
          : "Unable to access the microphone."

      onError?.(message)
      onStatusChange?.("error")
    }
  }

  function stopRecording() {
    if (mediaRecorderRef.current?.state === "recording") {
      mediaRecorderRef.current.stop()
    }
  }

  return (
    <div className="voice-recorder">
      <div className="button-row">
        <button
          className={`button ${isRecording ? "button-danger" : "button-outline"}`}
          type="button"
          disabled={disabled}
          onClick={isRecording ? stopRecording : startRecording}
        >
          {isRecording ? "Stop Recording" : "Start Recording"}
        </button>
      </div>
    </div>
  )
}
