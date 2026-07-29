#include "app/editor.h"
#include "app/timeline.h"
#include "foundation/log.h"
#include "foundation/math.h"
#include <iostream>

/// Application entry point.
/// Creates the Editor and Timeline, wires them together, and runs the main loop.
int main(int argc, char* argv[]) {
    (void)argc;
    (void)argv;

    // Configure logging to show debug messages.
    foundation::Logger::instance().setLevel(foundation::LogLevel::Debug);
    foundation::Logger::instance().info("Main", "Application starting");

    // Initialize the editor with a 1280x720 viewport.
    app::Editor editor;
    if (!editor.initialize(1280, 720)) {
        foundation::Logger::instance().fatal("Main", "Editor initialization failed");
        return 1;
    }

    // Initialize the timeline for audio/video sequencing.
    app::Timeline timeline;
    if (!timeline.initialize()) {
        foundation::Logger::instance().fatal("Main", "Timeline initialization failed");
        return 1;
    }

    // Create some scene objects to demonstrate cross-layer calls.
    auto* cube = editor.createObject("Cube", foundation::Vec3(0, 0, 0));
    auto* light = editor.createObject("PointLight", foundation::Vec3(5, 10, 5));
    (void)cube;
    (void)light;

    // Add an audio track with a clip.
    int musicTrack = timeline.addTrack("Music");
    timeline.addClipToTrack(musicTrack, "assets/bgm.wav", 0.0f);

    // Select the cube and move it.
    editor.selectObject("Cube");
    editor.moveSelected(foundation::Vec3(1, 0, -2));

    // Demonstrate a rotation using foundation::Quaternion.
    foundation::Quaternion rot = foundation::Quaternion::fromAxisAngle(
        foundation::Vec3(0, 1, 0), 0.7854f);  // 45 degrees around Y
    (void)rot;

    // Run the editor main loop (renders 3 frames then exits).
    editor.render();
    editor.run();

    // Start timeline playback briefly.
    timeline.play(0.0f);
    timeline.update(1.0f / 60.0f);
    timeline.stop();

    // Shutdown.
    timeline.shutdown();
    foundation::Logger::instance().info("Main", "Application exiting cleanly");
    return 0;
}
