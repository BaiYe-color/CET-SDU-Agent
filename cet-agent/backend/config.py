from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import ConfigDict, Field, PrivateAttr
from pydantic.dataclasses import dataclass as validated_dataclass
from pydantic_settings import BaseSettings, SettingsConfigDict

PROJECT_ROOT = Path(__file__).resolve().parent.parent

SpeechRate = Annotated[float, Field(ge=0.5, le=2.0, allow_inf_nan=False)]
VoiceId = Annotated[str, Field(min_length=1, max_length=128, pattern=r"^[^\x00-\x1f\x7f]+$")]


@validated_dataclass(frozen=True, config=ConfigDict(extra="forbid", str_strip_whitespace=True))
class SpeechOptions:
    listening_female: VoiceId
    listening_male: VoiceId
    narrator: VoiceId
    cet6_alt_male: VoiceId | None = None
    speaking_speed: SpeechRate = 1.0
    cet4_speed: SpeechRate = 1.0
    cet6_speed: SpeechRate = 1.25
    narrator_speed: SpeechRate = 1.0


@dataclass(frozen=True)
class TextModel:
    api_key: str = field(repr=False)
    base_url: str
    model: str
    protocol: str = "openai"
    voice: str = ""
    male_voice: str = ""
    speech: SpeechOptions | None = None

    def speech_options(self) -> SpeechOptions:
        if self.speech is not None:
            return self.speech
        if self.protocol == "edge":
            return SpeechOptions(self.voice, self.male_voice, self.voice)
        return SpeechOptions(
            "English_intellect_female_1", "English_Resonant_Man", "English_radiant_girl",
            cet6_alt_male="Indonesian_casual_reporter_vv2",
        )

    def select(self, requested: str | None) -> "TextModel":
        # Older clients still send DeepSeek defaults. Never move their request
        # to another provider, or send those model IDs to an OpenAI endpoint.
        if requested == self.model or (
            self.model.startswith("deepseek-")
            and requested in ("deepseek-flash", "deepseek-v4-pro")
        ):
            return replace(self, model=requested)
        return self


_DISABLED_MODEL = TextModel("", "", "模型配置不可用", "disabled")


class Settings(BaseSettings):
    # Each update replaces the whole mapping. A request keeps its original
    # immutable endpoint, model and key, even if the settings dialog saves.
    _model_routes: dict[str, TextModel] = PrivateAttr(default_factory=dict)
    _model_state: Literal["initial", "ready", "blocked"] = PrivateAttr(default="initial")
    model_config = SettingsConfigDict(
        env_file=PROJECT_ROOT / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    llm_provider: Literal["anthropic", "openai", "deepseek"] = "anthropic"

    anthropic_api_key: str = ""
    anthropic_base_url: str = "https://api.anthropic.com"
    anthropic_model: str = "claude-sonnet-4-6"

    openai_api_key: str = ""
    openai_base_url: str = "https://api.openai.com/v1"
    openai_model: str = "gpt-5.6"

    # Opt-in per reading/writing request. Legacy route is used only without
    # a main OPENAI_API_KEY, and only when all three memory fields are supplied.
    memory_enabled: bool = True
    memory_api_key: str = ""
    memory_base_url: str = ""
    memory_model: str = ""

    judge_provider: str = ""
    judge_model: str = ""
    judge_openai_api_key: str = ""
    judge_openai_base_url: str = ""

    # Legacy text routes are used only when the main OPENAI_API_KEY is absent.
    # Credentials, endpoint and model must be supplied as one complete route.
    speaking_api_key: str = ""
    speaking_base_url: str = ""
    speaking_model: str = ""

    # Local acoustic worker; coaching falls back to the writing model channel.
    pronunciation_service_url: str = "http://127.0.0.1:8001"
    pronunciation_api_key: str = ""
    pronunciation_base_url: str = ""

    # Embeddings — separate third channel from chat/judge. Default: DashScope
    # (Alibaba Tongyi) OpenAI-compatible, text-embedding-v3, 1024 dim. Any
    # provider exposing /v1/embeddings works; changing dim requires dropping
    # the vec_embedding_items virtual table so it can be recreated.
    embedding_provider: str = "openai"
    embedding_base_url: str = "https://dashscope.aliyuncs.com/compatible-mode/v1"
    embedding_api_key: str = ""
    embedding_model: str = "text-embedding-v3"
    embedding_dim: int = 1024

    rag_enabled: bool = True
    skill_dir: Path = PROJECT_ROOT / "skill"

    data_dir: Path = PROJECT_ROOT / "data"
    database_url: str = ""

    # Root of the listening exam-set library. Each level ("四级"/"六级") has
    # per-set subdirs like "25.12.四级第一套"; see backend/listening/parser.py.
    listening_root: Path = PROJECT_ROOT.parent / "听力"

    # Speaking mode — ASR (transcribe user's speech) + TTS (voice the reply).
    # Two independent providers:
    # - ASR: DashScope public gateway, qwen-audio-3.0-asr-flash. 7B+ multimodal
    #   audio LLM used for ASR — more robust to noisy mic + short + accented
    #   English than dedicated streaming ASR (paraformer-realtime-v2 was tried
    #   and reverted, quality regressed on real user audio). asr_options in the
    #   request locks the decoder to language[0] with LID disabled so short
    #   English clips don't get misidentified as Chinese.
    # - TTS: MiniMax T2A v2 (speech-2.8-turbo). Hex-encoded MP3 in JSON body.
    asr_api_key: str = ""
    asr_base_url: str = "https://dashscope.aliyuncs.com"
    asr_model: str = "qwen-audio-3.0-asr-flash"
    asr_language_hints: list[str] = ["en"]

    tts_provider: Literal["auto", "minimax", "edge"] = "auto"
    tts_edge_voice: str = "en-US-JennyNeural"
    tts_edge_male_voice: str = "en-US-GuyNeural"
    tts_api_key: str = ""
    tts_base_url: str = "https://api.minimaxi.chat/v1"
    tts_model: str = "speech-2.8-turbo"
    # MiniMax voice_id — check the MiniMax console for what's enabled on your
    # account. English options for CET tutoring: English_expressive_narrator /
    # English_CalmWoman / English_Trustworth_Man / English_UpbeatWoman.
    tts_voice: str = "Portuguese_SmartYoungGirl"

    # Legacy writing route. Main OPENAI_* configuration takes precedence.
    writing_api_key: str = ""
    writing_base_url: str = "https://api.deepseek.com"
    writing_model: str = "deepseek-flash"

    host: str = "127.0.0.1"
    port: int = 8000

    @property
    def skill_md_path(self) -> Path:
        return self.skill_dir / "SKILL.md"

    @property
    def model_requests_blocked(self) -> bool:
        """An unreadable saved configuration must not activate environment credentials."""
        return self._model_state == "blocked"

    @property
    def effective_asr_api_key(self) -> str:
        return self.service_model("asr").api_key

    @property
    def effective_writing_api_key(self) -> str:
        return self.text_model("writing").api_key

    def service_model(self, channel: str) -> TextModel:
        if self.model_requests_blocked:
            return _DISABLED_MODEL
        override = self._model_routes.get(channel)
        if override:
            return override
        if channel == "asr":
            # Preserve the original shared DashScope credential only for the same host.
            key = self.asr_api_key
            url = self.asr_base_url or "https://dashscope.aliyuncs.com"
            if (not key and urlsplit(url).hostname == urlsplit(self.embedding_base_url).hostname
                    and urlsplit(url).scheme == "https" and urlsplit(url).port in (443, None)):
                key = self.embedding_api_key
            return TextModel(key, url, self.asr_model, "dashscope")
        if channel == "embedding":
            return TextModel(self.embedding_api_key, self.embedding_base_url,
                             self.embedding_model, "embeddings")
        if channel == "tts":
            if self.tts_provider == "edge" or (self.tts_provider == "auto" and not self.tts_api_key):
                return TextModel("", "", "", "edge", self.tts_edge_voice, self.tts_edge_male_voice)
            return TextModel(self.tts_api_key, self.tts_base_url, self.tts_model,
                             "minimax", self.tts_voice)
        raise ValueError("Unknown service channel")

    def text_model(self, task: str = "main", model: str | None = None) -> TextModel:
        """Resolve a whole route; never combine keys and endpoints from different settings."""
        if self.model_requests_blocked:
            return _DISABLED_MODEL
        routes = self._model_routes
        override = routes.get(task) or routes.get("main")
        if override:
            return override.select(model)
        primary = TextModel(self.openai_api_key, self.openai_base_url, self.openai_model)
        if primary.api_key:
            return primary.select(model)
        if task == "chat" and self.llm_provider == "anthropic" and self.anthropic_api_key:
            return TextModel(self.anthropic_api_key, self.anthropic_base_url, self.anthropic_model, "anthropic")
        judge = TextModel(self.judge_openai_api_key, self.judge_openai_base_url, self.judge_model)
        writing = TextModel(self.writing_api_key, self.writing_base_url, self.writing_model)
        candidates = []
        if task == "speaking":
            candidates = [TextModel(self.speaking_api_key, self.speaking_base_url, self.speaking_model)]
        elif task == "writing":
            candidates = [writing, judge]
        elif task == "pronunciation":
            # Legacy pronunciation used the writing model; retain that only
            # with an explicitly paired endpoint belonging to the same host.
            if (self.pronunciation_base_url and
                    urlsplit(self.pronunciation_base_url).hostname == urlsplit(self.writing_base_url).hostname):
                candidates.append(TextModel(self.pronunciation_api_key, self.pronunciation_base_url, self.writing_model))
            candidates += [writing, judge]
        elif task == "judge":
            candidates = [judge]
        elif task == "memory":
            candidates = [TextModel(self.memory_api_key, self.memory_base_url, self.memory_model)]
        for candidate in candidates:
            if candidate.api_key and candidate.base_url and candidate.model:
                return candidate.select(model)
        return primary

    @property
    def effective_database_url(self) -> str:
        if self.database_url:
            return self.database_url
        db_path = (self.data_dir / "cet-agent.db").as_posix()
        return f"sqlite+aiosqlite:///{db_path}"


settings = Settings()
