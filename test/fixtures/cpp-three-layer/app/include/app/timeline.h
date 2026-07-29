#pragma once

#include "engine/audio.h"
#include "foundation/log.h"
#include <string>
#include <vector>
#include <memory>

namespace app {

/// A single track in the timeline (audio or video).
struct TimelineTrack {
    std::string name;
    bool muted = false;
    float volume = 1.0f;
    std::vector<std::string> clipPaths;
};

/// The timeline editor for sequencing audio/video clips.
/// Uses engine::AudioEngine for playback and foundation::Logger for diagnostics.
class Timeline {
public:
    Timeline();
    ~Timeline();

    /// Initializes the timeline and its audio backend.
    bool initialize();

    /// Shuts down the timeline and releases audio resources.
    void shutdown();

    /// Adds a new track with the given name.
    int addTrack(const std::string& name);

    /// Removes a track by index.
    void removeTrack(int index);

    /// Adds an audio clip to a track at the given time offset (seconds).
    bool addClipToTrack(int trackIndex, const std::string& clipPath, float timeOffset);

    /// Starts playback from the given time position.
    void play(float fromTime = 0.0f);

    /// Stops playback.
    void stop();

    /// Returns whether the timeline is currently playing.
    bool isPlaying() const;

    /// Returns the current playback position in seconds.
    float currentTime() const;

    /// Sets the playback position (seek).
    void seek(float timeSeconds);

    /// Returns the total duration of the timeline.
    float duration() const;

    /// Returns the number of tracks.
    int trackCount() const;

    /// Advances the timeline by deltaTime (called each frame).
    void update(float deltaTime);

private:
    std::unique_ptr<engine::AudioEngine> m_audioEngine;
    std::vector<TimelineTrack> m_tracks;
    float m_currentTime = 0.0f;
    float m_duration = 0.0f;
    bool m_playing = false;
    foundation::Logger& m_logger;
};

} // namespace app
