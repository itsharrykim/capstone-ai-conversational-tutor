"use client"

import { FormEvent, useEffect, useRef, useState } from "react"
import { VoiceRecorder } from "@/components/VoiceRecorder"
import {
  base64AudioToBlobUrl,
  playSpeakerTestTone,
  revokeBlobUrl,
} from "@/lib/audio"
import type {
  BootstrapResponse,
  ChatApiResponse,
  ChatMessage,
  FeedbackBlock,
  TutorTurnResponse,
  VoiceApiResponse,
} from "@/lib/types"

type MobilePanel = "chat" | "words" | "feedback"
type TtsApiResponse = {
  audioBase64?: string
  audioMimeType?: string
  error?: string
}

function getErrorMessage(payload: unknown): string {
  if (
    typeof payload === "object" &&
    payload !== null &&
    "error" in payload &&
    typeof payload.error === "string"
  ) {
    return payload.error
  }

  return "The request failed."
}

function formatStatusCopy(status: string): string {
  switch (status) {
    case "recording":
      return "Recording your voice..."
    case "uploading":
      return "Uploading audio..."
    case "processing":
      return "Thinking..."
    case "error":
      return "Something needs attention"
    case "ready":
      return "Tutor ready"
    default:
      return status
  }
}

function formatPlacementProgress(
  learnerTurnCount: number,
  totalTurns: number,
): number {
  if (totalTurns <= 0) {
    return 0
  }

  return Math.max(
    8,
    Math.min(100, Math.round((learnerTurnCount / totalTurns) * 100)),
  )
}

function getLatestAssistantMessageId(
  messages: ChatMessage[],
): string | undefined {
  return [...messages].reverse().find((message) => message.role === "assistant")
    ?.id
}

function getEmptyStateLabel(bootstrap: BootstrapResponse | null): string {
  if (!bootstrap || bootstrap.appMode === "onboarding") {
    return "Start the placement test to begin your English tutor journey."
  }

  if (bootstrap.appMode === "placement") {
    return "Your placement conversation will appear here."
  }

  return "Your guided lesson conversation will appear here."
}

function getStageLabel(stage?: string | null): string {
  if (!stage) {
    return "Not started"
  }

  return stage.replaceAll("_", " ")
}

export function LearningApp() {
  const [bootstrap, setBootstrap] = useState<BootstrapResponse | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [feedback, setFeedback] = useState<FeedbackBlock | null>(null)
  const [input, setInput] = useState("")
  const [statusText, setStatusText] = useState("Loading your tutor...")
  const [errorText, setErrorText] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [mobilePanel, setMobilePanel] = useState<MobilePanel>("chat")
  const [micTestActive, setMicTestActive] = useState(false)
  const [micTestStatus, setMicTestStatus] = useState("Mic not tested")
  const [micLevel, setMicLevel] = useState(0)
  const [speakerTestStatus, setSpeakerTestStatus] =
    useState("Speaker not tested")
  const messageAudioUrlsRef = useRef<Record<string, string>>({})
  const [messageAudioUrls, setMessageAudioUrls] = useState<
    Record<string, string>
  >({})
  const [loadingAudioMessageId, setLoadingAudioMessageId] = useState<
    string | null
  >(null)
  const messagesEndRef = useRef<HTMLDivElement | null>(null)
  const currentAudioElementRef = useRef<HTMLAudioElement | null>(null)
  const micTestStreamRef = useRef<MediaStream | null>(null)
  const micTestAudioContextRef = useRef<AudioContext | null>(null)
  const micTestAnimationFrameRef = useRef<number | null>(null)

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" })
  }, [messages])

  useEffect(() => {
    void loadBootstrap()

    return () => {
      currentAudioElementRef.current?.pause()
      cleanupMicTest()
      Object.values(messageAudioUrlsRef.current).forEach((url) =>
        revokeBlobUrl(url),
      )
    }
  }, [])

  function applyBootstrapState(
    nextBootstrap: BootstrapResponse,
    nextFeedback?: FeedbackBlock | null,
  ) {
    setBootstrap(nextBootstrap)
    setMessages(nextBootstrap.recentTurns)
    setFeedback(nextFeedback ?? nextBootstrap.latestFeedback ?? null)
    setMobilePanel("chat")

    if (nextBootstrap.appMode === "onboarding") {
      setStatusText("Ready to start placement")
      return
    }

    if (nextBootstrap.appMode === "placement") {
      setStatusText("Placement in progress")
      return
    }

    setStatusText("Lesson ready")
  }

  function applyTurnState(response: TutorTurnResponse) {
    applyBootstrapState(
      {
        appMode: response.appMode,
        learner: response.learner,
        placement: response.placement,
        lesson: response.lesson,
        recentTurns: response.recentTurns,
        latestFeedback: response.feedback ?? null,
      },
      response.feedback ?? null,
    )
  }

  async function loadBootstrap() {
    setIsLoading(true)
    setErrorText(null)

    try {
      const response = await fetch("/api/bootstrap", {
        cache: "no-store",
      })
      const payload = (await response.json()) as
        | BootstrapResponse
        | { error?: string }

      if (!response.ok || !("appMode" in payload)) {
        throw new Error(getErrorMessage(payload))
      }

      applyBootstrapState(payload)
    } catch (error) {
      setErrorText(
        error instanceof Error
          ? error.message
          : "Unable to load the tutor workspace.",
      )
      setStatusText("Unable to load tutor")
    } finally {
      setIsLoading(false)
    }
  }

  function clearError() {
    setErrorText(null)
  }

  function cleanupMicTest() {
    if (micTestAnimationFrameRef.current !== null) {
      cancelAnimationFrame(micTestAnimationFrameRef.current)
      micTestAnimationFrameRef.current = null
    }

    micTestStreamRef.current?.getTracks().forEach((track) => track.stop())
    micTestStreamRef.current = null

    if (micTestAudioContextRef.current) {
      void micTestAudioContextRef.current.close()
      micTestAudioContextRef.current = null
    }
  }

  async function startMicTest() {
    clearError()

    try {
      cleanupMicTest()

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const audioContext = new AudioContext()
      const analyser = audioContext.createAnalyser()
      const source = audioContext.createMediaStreamSource(stream)

      analyser.fftSize = 2048
      source.connect(analyser)
      await audioContext.resume()

      const sampleBuffer = new Uint8Array(analyser.fftSize)

      micTestStreamRef.current = stream
      micTestAudioContextRef.current = audioContext
      setMicTestActive(true)
      setMicTestStatus("Mic connected. Speak to test.")

      const updateLevel = () => {
        analyser.getByteTimeDomainData(sampleBuffer)

        let sumSquares = 0
        for (const value of sampleBuffer) {
          const normalized = (value - 128) / 128
          sumSquares += normalized * normalized
        }

        const rms = Math.sqrt(sumSquares / sampleBuffer.length)
        const nextLevel = Math.min(100, Math.round(rms * 280))

        setMicLevel(nextLevel)
        setMicTestStatus(
          nextLevel > 8
            ? `Mic signal detected (${nextLevel}%)`
            : "Mic connected. Speak to test.",
        )
        micTestAnimationFrameRef.current = requestAnimationFrame(updateLevel)
      }

      updateLevel()
    } catch (error) {
      setMicTestActive(false)
      setMicLevel(0)
      setMicTestStatus("Mic test failed")
      setErrorText(
        error instanceof DOMException &&
          (error.name === "NotAllowedError" || error.name === "SecurityError")
          ? "Microphone permission was denied."
          : "Unable to access the microphone for testing.",
      )
    }
  }

  function stopMicTest() {
    cleanupMicTest()
    setMicTestActive(false)
    setMicLevel(0)
    setMicTestStatus("Mic test stopped")
  }

  async function handleSpeakerTest() {
    clearError()
    setSpeakerTestStatus("Playing speaker test tone...")

    try {
      await playSpeakerTestTone()
      setSpeakerTestStatus("Speaker test tone played")
    } catch (error) {
      setSpeakerTestStatus("Speaker test failed")
      setErrorText(
        error instanceof Error
          ? error.message
          : "Unable to play the speaker test tone.",
      )
    }
  }

  async function playMessageAudio(messageId: string) {
    try {
      let url = messageAudioUrlsRef.current[messageId]

      if (!url) {
        const message = messages.find((item) => item.id === messageId)
        if (
          !message ||
          message.role !== "assistant" ||
          !message.content.trim()
        ) {
          return
        }

        setLoadingAudioMessageId(messageId)

        const response = await fetch("/api/tts", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ text: message.content }),
        })
        const payload = (await response.json()) as TtsApiResponse

        if (
          !response.ok ||
          !payload.audioBase64 ||
          typeof payload.audioBase64 !== "string"
        ) {
          throw new Error(getErrorMessage(payload))
        }

        const objectUrl = base64AudioToBlobUrl(
          payload.audioBase64,
          payload.audioMimeType || "audio/mpeg",
        )
        const nextUrls = {
          ...messageAudioUrlsRef.current,
          [messageId]: objectUrl,
        }
        messageAudioUrlsRef.current = nextUrls
        setMessageAudioUrls(nextUrls)
        url = objectUrl
      }

      currentAudioElementRef.current?.pause()
      const audio = new Audio(url)
      currentAudioElementRef.current = audio
      setStatusText("Replaying tutor audio")
      await audio.play()
      setStatusText("Tutor ready")
    } catch (error) {
      setErrorText(
        error instanceof Error
          ? error.message
          : "Unable to play tutor audio for this message.",
      )
      setStatusText("Audio replay was blocked")
    } finally {
      setLoadingAudioMessageId(null)
    }
  }

  async function playAssistantAudio(
    audioBase64?: string,
    audioMimeType?: string,
    messageId?: string,
  ) {
    if (!audioBase64) {
      return
    }

    try {
      currentAudioElementRef.current?.pause()

      const objectUrl = base64AudioToBlobUrl(
        audioBase64,
        audioMimeType || "audio/mpeg",
      )

      if (messageId) {
        const previousUrl = messageAudioUrlsRef.current[messageId]
        if (previousUrl) {
          revokeBlobUrl(previousUrl)
        }

        const nextUrls = {
          ...messageAudioUrlsRef.current,
          [messageId]: objectUrl,
        }
        messageAudioUrlsRef.current = nextUrls
        setMessageAudioUrls(nextUrls)
      }

      const audio = new Audio(objectUrl)
      currentAudioElementRef.current = audio
      await audio.play()
    } catch {
      setStatusText("Reply ready, but audio autoplay was blocked")
    }
  }

  async function runBootstrapAction(
    endpoint:
      | "/api/placement/start"
      | "/api/placement/reset"
      | "/api/account/reset"
      | "/api/lesson/next",
    loadingLabel: string,
  ) {
    clearError()
    setIsSubmitting(true)
    setStatusText(loadingLabel)

    try {
      const response = await fetch(endpoint, {
        method: "POST",
      })
      const payload = (await response.json()) as
        | BootstrapResponse
        | { error?: string }

      if (!response.ok || !("appMode" in payload)) {
        throw new Error(getErrorMessage(payload))
      }

      applyBootstrapState(payload)
    } catch (error) {
      setErrorText(
        error instanceof Error ? error.message : "Unable to update the tutor.",
      )
      setStatusText("Action failed")
    } finally {
      setIsSubmitting(false)
    }
  }

  async function handleTextSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()

    const message = input.trim()
    if (!message || isSubmitting || !bootstrap) {
      return
    }

    if (bootstrap.appMode !== "placement" && bootstrap.appMode !== "lesson") {
      setErrorText("Start the placement test before sending a message.")
      return
    }

    clearError()
    setIsSubmitting(true)
    setStatusText("Thinking...")
    setInput("")

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message,
          appMode: bootstrap.appMode,
          learnerId: bootstrap.learner.id,
          activeLessonId: bootstrap.lesson?.id,
        }),
      })

      const payload = (await response.json()) as
        | ChatApiResponse
        | { error?: string }

      if (!response.ok || !("assistantReply" in payload)) {
        throw new Error(getErrorMessage(payload))
      }

      applyTurnState(payload)
      await playAssistantAudio(
        payload.audioBase64,
        payload.audioMimeType,
        getLatestAssistantMessageId(payload.recentTurns),
      )
      setStatusText(
        payload.appMode === "placement"
          ? "Placement updated"
          : "Lesson updated",
      )
    } catch (error) {
      setInput(message)
      setErrorText(
        error instanceof Error ? error.message : "Unable to send text message.",
      )
      setStatusText("Message failed")
    } finally {
      setIsSubmitting(false)
    }
  }

  async function handleVoiceUpload(file: File) {
    if (!bootstrap) {
      return
    }

    if (bootstrap.appMode !== "placement" && bootstrap.appMode !== "lesson") {
      setErrorText("Start the placement test before recording a response.")
      return
    }

    clearError()
    setIsSubmitting(true)
    setStatusText("Uploading audio...")

    const formData = new FormData()
    formData.append("audio", file, file.name)
    formData.append("appMode", bootstrap.appMode)
    formData.append("learnerId", bootstrap.learner.id)

    if (bootstrap.lesson?.id) {
      formData.append("activeLessonId", bootstrap.lesson.id)
    }

    try {
      const response = await fetch("/api/voice", {
        method: "POST",
        body: formData,
      })
      const payload = (await response.json()) as
        | VoiceApiResponse
        | { error?: string }

      if (!response.ok || !("assistantReply" in payload)) {
        throw new Error(getErrorMessage(payload))
      }

      applyTurnState(payload)
      await playAssistantAudio(
        payload.audioBase64,
        payload.audioMimeType,
        getLatestAssistantMessageId(payload.recentTurns),
      )
      setStatusText(
        payload.transcript
          ? `Heard: ${payload.transcript}`
          : "Voice response processed",
      )
    } catch (error) {
      setErrorText(
        error instanceof Error
          ? error.message
          : "Unable to process voice message.",
      )
      setStatusText("Voice response failed")
    } finally {
      setIsSubmitting(false)
    }
  }

  const learner = bootstrap?.learner ?? null
  const placement = bootstrap?.placement ?? null
  const lesson = bootstrap?.lesson ?? null
  const placementProgress = placement
    ? formatPlacementProgress(placement.learnerTurnCount, placement.totalTurns)
    : 0
  const isPlacementMode = bootstrap?.appMode === "placement"
  const isLessonMode = bootstrap?.appMode === "lesson"
  const heroStatus = isPlacementMode
    ? `Turn ${placement?.learnerTurnCount ?? 0} of ${placement?.totalTurns ?? 0}`
    : isLessonMode
      ? `${lesson?.progressPercent ?? 0}% complete`
      : "Placement takes a few minutes"
  const learnerDisplayName = learner?.name?.trim() || "Not set"
  const placementHeading = learner?.name?.trim()
    ? `Find ${learner.name}'s English level`
    : "Find the learner's English level"

  return (
    <div className="learning-app">
      <header className="intro-shell panel-card">
        <div className="intro-main">
          <span className="eyebrow">Capstone Project - Harry Kim</span>
          <h1>Conversational AI English Tutor</h1>

          {bootstrap?.appMode === "onboarding" && (
            <div className="hero-actions">
              <button
                className="button button-primary button-hero"
                type="button"
                disabled={isSubmitting}
                onClick={() =>
                  void runBootstrapAction(
                    "/api/placement/start",
                    "Starting placement...",
                  )
                }
              >
                Start placement test
              </button>
              <p className="helper-copy">
                Placement takes a few minutes and unlocks your first lesson
                immediately.
              </p>
            </div>
          )}
        </div>

        <aside className="intro-summary">
          <div className="summary-card">
            <span className="metric-label">Mode</span>
            <strong className="metric-value">
              {bootstrap ? bootstrap.appMode : "loading"}
            </strong>
          </div>
          <div className="summary-card">
            <span className="metric-label">Learner</span>
            <strong className="metric-value">{learnerDisplayName}</strong>
          </div>
          <div className="summary-card">
            <span className="metric-label">Proficiency Level</span>
            <strong className="metric-value metric-value-compact">
              {learner?.cefrLevel ?? "Not set"}
            </strong>
          </div>
        </aside>
      </header>

      {errorText && (
        <div className="error-banner" aria-live="polite">
          {errorText}
        </div>
      )}

      {isLoading ? (
        <section className="workspace-shell workspace-loading">
          <div className="panel-card loading-card">
            <p className="section-label">Preparing workspace</p>
            <h2>Loading your learner profile...</h2>
          </div>
        </section>
      ) : bootstrap?.appMode === "onboarding" ? (
        <section className="workspace-shell">
          <article className="panel-card onboarding-panel">
            <div className="onboarding-header">
              <div>
                <p className="section-label">Step 1</p>
                <h2>Start with a short English placement conversation.</h2>
              </div>
              <span className="summary-note">Usually 5 to 7 turns</span>
            </div>

            <p className="onboarding-copy">
              The tutor estimates the learner&apos;s level first, then opens a
              lesson with vocabulary and speaking practice at the right
              difficulty.
            </p>
          </article>
        </section>
      ) : isPlacementMode && placement ? (
        <section className="workspace-shell placement-shell">
          <div className="workspace-topbar workspace-topbar-compact">
            <div className="topbar-primary">
              <span className="cefr-badge">
                {learner?.cefrLevel ?? "Placement"}
              </span>
              <div>
                <p className="section-label">Placement in progress</p>
                <h2>{placementHeading}</h2>
              </div>
            </div>
            <div className="topbar-actions">
              <span className="mini-pill">{statusText}</span>
              <button
                className="button button-outline"
                type="button"
                disabled={isSubmitting}
                onClick={() =>
                  void runBootstrapAction(
                    "/api/placement/reset",
                    "Restarting placement...",
                  )
                }
              >
                Retake placement
              </button>
              <button
                className="button button-danger"
                type="button"
                disabled={isSubmitting}
                onClick={() =>
                  void runBootstrapAction(
                    "/api/account/reset",
                    "Resetting account...",
                  )
                }
              >
                Reset account
              </button>
            </div>
          </div>

          <div className="placement-grid">
            <section className="panel-card placement-focus">
              <div className="placement-focus-header">
                <div>
                  <p className="section-label">Guided assessment</p>
                  <h3>Answer in English</h3>
                </div>
                <span className="summary-note">
                  Turn {placement.learnerTurnCount} / {placement.totalTurns}
                </span>
              </div>

              <div className="progress-track" aria-hidden="true">
                <div
                  className="progress-fill"
                  style={{ width: `${placementProgress}%` }}
                />
              </div>

              <div className="prompt-card prompt-card-strong">
                <span className="prompt-label">Current tutor prompt</span>
                <p>
                  {placement.latestPrompt ??
                    "Answer the tutor in English to continue the placement test."}
                </p>
              </div>

              <div className="expectation-row">
                <span className="mini-pill">Natural answers are okay</span>
                <span className="mini-pill">Voice or text</span>
                <span className="mini-pill">Progress {placementProgress}%</span>
              </div>

              <div className="messages placement-messages" aria-live="polite">
                {messages.length === 0 ? (
                  <div className="empty-state">
                    {getEmptyStateLabel(bootstrap)}
                  </div>
                ) : (
                  messages.map((message) => (
                    <article
                      key={message.id}
                      className={`message message-${message.role}`}
                    >
                      <strong>{message.role}</strong>
                      {message.content}
                      {message.role === "assistant" && (
                        <div>
                          <button
                            className="msg-play-btn"
                            type="button"
                            aria-label="Replay tutor audio"
                            disabled={loadingAudioMessageId === message.id}
                            onClick={() => void playMessageAudio(message.id)}
                          >
                            {loadingAudioMessageId === message.id
                              ? "Loading..."
                              : messageAudioUrls[message.id]
                                ? "Replay"
                                : "Play audio"}
                          </button>
                        </div>
                      )}
                    </article>
                  ))
                )}
                <div ref={messagesEndRef} />
              </div>

              <div className="composer composer-card">
                <div className="composer-intro">
                  <strong>Your response</strong>
                  <span>Type or record your answer in English.</span>
                </div>

                <form className="composer-form" onSubmit={handleTextSubmit}>
                  <input
                    className="text-input"
                    type="text"
                    placeholder="Answer in English..."
                    value={input}
                    onChange={(event) => setInput(event.target.value)}
                    disabled={isSubmitting}
                  />
                  <button
                    className="button button-primary"
                    type="submit"
                    disabled={isSubmitting || !input.trim()}
                  >
                    {isSubmitting ? "Sending..." : "Send"}
                  </button>
                </form>

                <VoiceRecorder
                  disabled={isSubmitting}
                  onStatusChange={(status) =>
                    setStatusText(formatStatusCopy(status))
                  }
                  onError={setErrorText}
                  onVoiceReady={handleVoiceUpload}
                />
              </div>
            </section>

            <aside className="panel-card placement-support">
              <article className="support-note">
                <p className="section-label">What happens next</p>
                <h3>
                  The tutor will estimate a proficiency level and start a
                  lesson.
                </h3>
                <p className="caption">
                  You do not need perfect grammar. The goal is to understand the
                  learner&apos;s current speaking range.
                </p>
              </article>

              <article className="support-note">
                <p className="section-label">Session status</p>
                <div className="stack-list">
                  <span>Learner: {learnerDisplayName}</span>
                  <span>Current mode: placement</span>
                  <span>
                    Proficiency Level: {learner?.cefrLevel ?? "Not set"}
                  </span>
                  <span>Tutor status: {statusText}</span>
                </div>
              </article>
            </aside>
          </div>
        </section>
      ) : (
        <section className="workspace-shell">
          <div className="workspace-topbar workspace-topbar-compact">
            <div className="topbar-primary">
              <span className="cefr-badge">
                {learner?.cefrLevel ?? "Lesson"}
              </span>
              <div>
                <p className="section-label">Guided lesson</p>
                <h2>{lesson?.objective}</h2>
              </div>
            </div>
            <div className="topbar-actions">
              {placement?.result && (
                <div className="confidence-pill">
                  Confidence {placement.result.confidence}%
                </div>
              )}
              <span className="mini-pill">{lesson?.progressPercent ?? 0}%</span>
              <button
                className="button button-outline"
                type="button"
                disabled={isSubmitting}
                onClick={() =>
                  void runBootstrapAction(
                    "/api/placement/reset",
                    "Restarting placement...",
                  )
                }
              >
                Retake placement
              </button>
              <button
                className="button button-danger"
                type="button"
                disabled={isSubmitting}
                onClick={() =>
                  void runBootstrapAction(
                    "/api/account/reset",
                    "Resetting account...",
                  )
                }
              >
                Reset account
              </button>
              {lesson?.completed && (
                <button
                  className="button button-primary"
                  type="button"
                  disabled={isSubmitting}
                  onClick={() =>
                    void runBootstrapAction(
                      "/api/lesson/next",
                      "Preparing next lesson...",
                    )
                  }
                >
                  Start next lesson
                </button>
              )}
            </div>
          </div>

          <div className="mobile-panel-switcher panel-card panel-card-soft">
            <button
              className={`panel-tab${mobilePanel === "chat" ? " panel-tab-active" : ""}`}
              type="button"
              onClick={() => setMobilePanel("chat")}
            >
              Chat
            </button>
            <button
              className={`panel-tab${mobilePanel === "words" ? " panel-tab-active" : ""}`}
              type="button"
              onClick={() => setMobilePanel("words")}
            >
              Words
            </button>
            <button
              className={`panel-tab${mobilePanel === "feedback" ? " panel-tab-active" : ""}`}
              type="button"
              onClick={() => setMobilePanel("feedback")}
            >
              Feedback
            </button>
          </div>

          <div className="lesson-grid lesson-grid-balanced">
            <aside
              className={`panel-card panel-card-soft lesson-panel side-panel panel-words${
                mobilePanel === "words" ? " panel-mobile-active" : ""
              }`}
            >
              <div className="panel-header panel-header-soft">
                <div>
                  <p className="section-label">Vocabulary</p>
                  <h3>{lesson?.theme}</h3>
                </div>
                <span className="mini-pill">
                  {lesson?.vocabulary.length ?? 0}
                </span>
              </div>

              {lesson ? (
                <div className="vocabulary-list">
                  {lesson.vocabulary.map((item) => (
                    <article key={item.word} className="vocabulary-card">
                      <div className="vocabulary-header">
                        <div>
                          <strong className="word-title">{item.word}</strong>
                          <p className="definition-text">{item.definition}</p>
                        </div>
                        <span
                          className={`mastery-pill mastery-${item.mastery}`}
                        >
                          {item.mastery}
                        </span>
                      </div>
                      <p className="caption">{item.example}</p>
                      {item.tip && <p className="tip-text">Tip: {item.tip}</p>}
                    </article>
                  ))}
                </div>
              ) : (
                <div className="empty-panel">
                  Vocabulary cards will appear after placement is completed.
                </div>
              )}
            </aside>

            <section
              className={`panel-card lesson-panel panel-chat panel-chat-primary${
                mobilePanel === "chat" ? " panel-mobile-active" : ""
              }`}
            >
              <div className="panel-header">
                <div>
                  <p className="section-label">Conversation</p>
                  <h3>{lesson?.scenario}</h3>
                </div>
                <div className="chat-header-meta">
                  <span className="mini-pill">{statusText}</span>
                  <span className="mini-pill">
                    Stage {getStageLabel(lesson?.stage)}
                  </span>
                </div>
              </div>

              <div className="messages" aria-live="polite">
                {messages.length === 0 ? (
                  <div className="empty-state">
                    {getEmptyStateLabel(bootstrap)}
                  </div>
                ) : (
                  messages.map((message) => (
                    <article
                      key={message.id}
                      className={`message message-${message.role}`}
                    >
                      <strong>{message.role}</strong>
                      {message.content}
                      {message.role === "assistant" && (
                        <div>
                          <button
                            className="msg-play-btn"
                            type="button"
                            aria-label="Replay tutor audio"
                            disabled={loadingAudioMessageId === message.id}
                            onClick={() => void playMessageAudio(message.id)}
                          >
                            {loadingAudioMessageId === message.id
                              ? "Loading..."
                              : messageAudioUrls[message.id]
                                ? "Replay"
                                : "Play audio"}
                          </button>
                        </div>
                      )}
                    </article>
                  ))
                )}
                <div ref={messagesEndRef} />
              </div>

              <div className="composer composer-card">
                <div className="composer-intro">
                  <strong>Your response</strong>
                  <span>Keep the conversation going in English.</span>
                </div>

                <form className="composer-form" onSubmit={handleTextSubmit}>
                  <input
                    className="text-input"
                    type="text"
                    placeholder="Write your English response..."
                    value={input}
                    onChange={(event) => setInput(event.target.value)}
                    disabled={isSubmitting}
                  />
                  <button
                    className="button button-primary"
                    type="submit"
                    disabled={isSubmitting || !input.trim()}
                  >
                    {isSubmitting ? "Sending..." : "Send"}
                  </button>
                </form>

                <VoiceRecorder
                  disabled={isSubmitting}
                  onStatusChange={(status) =>
                    setStatusText(formatStatusCopy(status))
                  }
                  onError={setErrorText}
                  onVoiceReady={handleVoiceUpload}
                />
              </div>
            </section>

            <aside
              className={`panel-card panel-card-soft lesson-panel side-panel panel-feedback${
                mobilePanel === "feedback" ? " panel-mobile-active" : ""
              }`}
            >
              <div className="panel-header panel-header-soft">
                <div>
                  <p className="section-label">Coach notes</p>
                  <h3>Feedback and progress</h3>
                </div>
                <span className="mini-pill">
                  {lesson?.progressPercent ?? 0}%
                </span>
              </div>

              {feedback ? (
                <article className="feedback-card feedback-card-hero">
                  <p className="section-label">Latest coaching note</p>
                  <h4>{feedback.encouragement}</h4>
                  {feedback.speakingTip && (
                    <p className="tip-text">
                      Speaking tip: {feedback.speakingTip}
                    </p>
                  )}
                  {feedback.retryPrompt && (
                    <p className="tip-text">
                      Try again: {feedback.retryPrompt}
                    </p>
                  )}
                </article>
              ) : (
                <div className="empty-panel">
                  Feedback will appear here after the tutor evaluates a lesson
                  response.
                </div>
              )}

              <article className="feedback-card">
                <p className="section-label">Corrections</p>
                <div className="corrections-list">
                  {feedback?.corrections.length ? (
                    feedback.corrections.map((item, index) => (
                      <article
                        key={`${item.original}-${index}`}
                        className="correction-card"
                      >
                        <span
                          className={`mini-pill mini-pill-${item.severity}`}
                        >
                          {item.severity}
                        </span>
                        <p>
                          <strong>You said:</strong> {item.original}
                        </p>
                        <p>
                          <strong>Better:</strong> {item.corrected}
                        </p>
                        <p className="caption">{item.explanation}</p>
                      </article>
                    ))
                  ) : (
                    <p className="caption">No corrections for this turn.</p>
                  )}
                </div>
              </article>

              <article className="feedback-card">
                <p className="section-label">Lesson progress</p>
                <div className="stack-list">
                  <span>Stage: {getStageLabel(lesson?.stage)}</span>
                  <span>Next task: {lesson?.nextTask}</span>
                  {lesson?.recap && <span>Recap: {lesson.recap}</span>}
                  {placement?.result && (
                    <span>
                      Placement confidence: {placement.result.confidence}%
                    </span>
                  )}
                </div>
              </article>

              <details className="support-disclosure">
                <summary>Audio diagnostics</summary>
                <div className="support-disclosure-content">
                  <div className="stack-list">
                    <span>{micTestStatus}</span>
                    <span>Mic level: {micLevel}%</span>
                    <span>{speakerTestStatus}</span>
                  </div>
                  <div className="button-row">
                    <button
                      className={`button ${
                        micTestActive ? "button-danger" : "button-outline"
                      }`}
                      type="button"
                      onClick={micTestActive ? stopMicTest : startMicTest}
                    >
                      {micTestActive ? "Stop mic test" : "Test mic"}
                    </button>
                    <button
                      className="button button-outline"
                      type="button"
                      onClick={() => void handleSpeakerTest()}
                    >
                      Test speaker
                    </button>
                  </div>
                </div>
              </details>
            </aside>
          </div>
        </section>
      )}
    </div>
  )
}
