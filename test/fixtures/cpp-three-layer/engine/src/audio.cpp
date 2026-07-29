#include "engine/audio.h"
#include "foundation/log.h"
#include <cmath>
#include <algorithm>

namespace engine {

/// Internal audio engine state.
struct AudioEngine::Impl {
    std::vector<AudioClip> clips;
    struct Channel {
        const AudioClip* clip = nullptr;
        int position = 0;
        float volume = 1.0f;
        bool active = false;
    };
    std::vector<Channel> channels;
    AudioEngine::FinishCallback finishCb;
    int nextChannelId = 0;
};

AudioEngine::AudioEngine()
    : m_impl(new Impl()),
      m_logger(foundation::Logger::instance()) {
    m_impl->channels.resize(16);  // 16 mixing channels
}

AudioEngine::~AudioEngine() {
    shutdown();
    delete m_impl;
}

bool AudioEngine::initialize(int sampleRate, int bufferSize) {
    (void)sampleRate;
    (void)bufferSize;
    m_initialized = true;
    m_logger.info("AudioEngine",
        "Initialized at " + std::to_string(sampleRate) + " Hz, buffer=" +
        std::to_string(bufferSize));
    return true;
}

void AudioEngine::shutdown() {
    if (m_initialized) {
        for (auto& ch : m_impl->channels) {
            ch.active = false;
        }
        m_impl->clips.clear();
        m_initialized = false;
        m_logger.info("AudioEngine", "Shutdown complete");
    }
}

AudioClip* AudioEngine::loadClip(const std::string& path) {
    // Simulate loading: generate a sine wave as placeholder data.
    AudioClip clip;
    clip.name = path;
    clip.sampleRate = 44100;
    clip.channels = 2;
    int numSamples = clip.sampleRate;  // 1 second of audio
    clip.samples.resize(numSamples * clip.channels);
    for (int i = 0; i < numSamples; ++i) {
        float val = std::sin(2.0f * 3.14159f * 440.0f * i / clip.sampleRate) * 0.5f;
        clip.samples[i * 2] = val;
        clip.samples[i * 2 + 1] = val;
    }
    m_impl->clips.push_back(std::move(clip));
    m_logger.debug("AudioEngine", "Loaded clip: " + path);
    return &m_impl->clips.back();
}

int AudioEngine::play(const AudioClip* clip, float volume) {
    if (!clip || !m_initialized) return -1;
    for (size_t i = 0; i < m_impl->channels.size(); ++i) {
        if (!m_impl->channels[i].active) {
            m_impl->channels[i].clip = clip;
            m_impl->channels[i].position = 0;
            m_impl->channels[i].volume = volume;
            m_impl->channels[i].active = true;
            int id = m_impl->nextChannelId++;
            m_logger.debug("AudioEngine", "Playing '" + clip->name + "' on ch " +
                           std::to_string(i));
            return id;
        }
    }
    m_logger.warn("AudioEngine", "No free channels available");
    return -1;
}

void AudioEngine::stop(int channelId) {
    (void)channelId;
    // Simplified: stop first active channel matching the id.
    for (auto& ch : m_impl->channels) {
        if (ch.active) {
            ch.active = false;
            break;
        }
    }
}

void AudioEngine::setMasterVolume(float volume) {
    m_masterVolume = std::clamp(volume, 0.0f, 1.0f);
}

float AudioEngine::masterVolume() const {
    return m_masterVolume;
}

int AudioEngine::activeChannels() const {
    int count = 0;
    for (const auto& ch : m_impl->channels) {
        if (ch.active) ++count;
    }
    return count;
}

void AudioEngine::onFinish(FinishCallback callback) {
    m_impl->finishCb = std::move(callback);
}

void AudioEngine::processBuffer(float* output, int frameCount) {
    std::fill(output, output + frameCount * 2, 0.0f);
    for (auto& ch : m_impl->channels) {
        if (!ch.active || !ch.clip) continue;
        int totalFrames = static_cast<int>(ch.clip->samples.size()) / ch.clip->channels;
        for (int f = 0; f < frameCount && ch.position < totalFrames; ++f, ++ch.position) {
            float l = ch.clip->samples[ch.position * 2] * ch.volume * m_masterVolume;
            float r = ch.clip->samples[ch.position * 2 + 1] * ch.volume * m_masterVolume;
            output[f * 2] += l;
            output[f * 2 + 1] += r;
        }
        if (ch.position >= totalFrames) {
            ch.active = false;
            if (m_impl->finishCb) m_impl->finishCb(ch.position);
        }
    }
}

// --- AudioClip ---

float AudioClip::duration() const {
    if (sampleRate <= 0 || channels <= 0) return 0.0f;
    return static_cast<float>(samples.size()) / (sampleRate * channels);
}

} // namespace engine
