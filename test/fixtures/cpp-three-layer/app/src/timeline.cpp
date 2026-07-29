#include "app/timeline.h"
#include "engine/audio.h"
#include "foundation/log.h"
#include <algorithm>

namespace app {

Timeline::Timeline()
    : m_audioEngine(std::make_unique<engine::AudioEngine>()),
      m_logger(foundation::Logger::instance()) {}

Timeline::~Timeline() {
    shutdown();
}

bool Timeline::initialize() {
    m_logger.info("Timeline", "Initializing timeline...");
    if (!m_audioEngine->initialize(44100, 1024)) {
        m_logger.error("Timeline", "Failed to initialize audio engine");
        return false;
    }
    m_logger.info("Timeline", "Timeline ready");
    return true;
}

void Timeline::shutdown() {
    if (m_audioEngine) {
        m_audioEngine->shutdown();
    }
    m_tracks.clear();
    m_playing = false;
    m_currentTime = 0.0f;
}

int Timeline::addTrack(const std::string& name) {
    TimelineTrack track;
    track.name = name;
    m_tracks.push_back(std::move(track));
    m_logger.debug("Timeline", "Added track: " + name);
    return static_cast<int>(m_tracks.size()) - 1;
}

void Timeline::removeTrack(int index) {
    if (index >= 0 && index < static_cast<int>(m_tracks.size())) {
        m_logger.debug("Timeline", "Removed track: " + m_tracks[index].name);
        m_tracks.erase(m_tracks.begin() + index);
    }
}

bool Timeline::addClipToTrack(int trackIndex, const std::string& clipPath,
                              float timeOffset) {
    if (trackIndex < 0 || trackIndex >= static_cast<int>(m_tracks.size())) {
        m_logger.warn("Timeline", "Invalid track index");
        return false;
    }
    (void)timeOffset;
    m_tracks[trackIndex].clipPaths.push_back(clipPath);

    // Load the clip into the audio engine for playback.
    auto* clip = m_audioEngine->loadClip(clipPath);
    if (clip) {
        float clipDuration = clip->duration();
        m_duration = std::max(m_duration, timeOffset + clipDuration);
    }
    return true;
}

void Timeline::play(float fromTime) {
    m_currentTime = fromTime;
    m_playing = true;

    // Start playback of all clips on unmuted tracks.
    for (auto& track : m_tracks) {
        if (track.muted) continue;
        for (const auto& path : track.clipPaths) {
            auto* clip = m_audioEngine->loadClip(path);
            if (clip) {
                m_audioEngine->play(clip, track.volume);
            }
        }
    }
    m_logger.info("Timeline", "Playback started at " + std::to_string(fromTime) + "s");
}

void Timeline::stop() {
    m_playing = false;
    m_logger.info("Timeline", "Playback stopped at " + std::to_string(m_currentTime) + "s");
}

bool Timeline::isPlaying() const {
    return m_playing;
}

float Timeline::currentTime() const {
    return m_currentTime;
}

void Timeline::seek(float timeSeconds) {
    m_currentTime = std::clamp(timeSeconds, 0.0f, m_duration);
    m_logger.debug("Timeline", "Seeked to " + std::to_string(m_currentTime) + "s");
}

float Timeline::duration() const {
    return m_duration;
}

int Timeline::trackCount() const {
    return static_cast<int>(m_tracks.size());
}

void Timeline::update(float deltaTime) {
    if (!m_playing) return;
    m_currentTime += deltaTime;
    if (m_currentTime >= m_duration) {
        m_currentTime = m_duration;
        stop();
    }
}

} // namespace app
