import type { Viewport } from "@popkorn/player";
import { computeViewport, RenderLoop, viewportMatrix } from "@popkorn/player";
import type { ISkiaViewApi } from "@shopify/react-native-skia";
import { Skia, SkiaPictureView } from "@shopify/react-native-skia";
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { type GestureResponderEvent, View } from "react-native";
import {
  buildScene,
  createHostApi,
  makeMachineEventCallback,
  type PopkornViewRef,
  touchToScene,
} from "./interop.js";
import { SkiaRenderer } from "./skia-renderer.js";

export type { PopkornViewRef } from "./interop.js";

// SkiaViewApi is a native-injected global, the seam SkiaPictureView uses to push its `picture`.
const getSkiaViewApi = (): ISkiaViewApi | undefined =>
  (globalThis as unknown as { SkiaViewApi?: ISkiaViewApi }).SkiaViewApi;

export interface PopkornViewProps {
  /** Popkorn DSL source (the `.css` scene). */
  source: string;
  /** Layout size in px, also the Skia backing size (dpr 1). */
  width: number;
  height: number;
  /** Start the timeline on mount (default true). */
  autoplay?: boolean;
  /** Wrap the timeline at the scene duration (default false). */
  loop?: boolean;
  /** Freeze the timeline without tearing down the loop (e.g. behind a modal). */
  paused?: boolean;
  /** A state machine transitioned (fires per `@machine` transition). */
  onStateChange?: (e: { machine: string; from: string; to: string }) => void;
  /** A state emitted an event (`emit: name` on entry). */
  onMachineEvent?: (e: { machine: string; name: string }) => void;
  /** The scene can't be parsed or built (default: logged). The last good frame stays. */
  onError?: (error: unknown) => void;
}

/**
 * Renders a Popkorn scene through React Native Skia. Each frame's SkPicture is
 * pushed to the native view imperatively, so React re-renders only on source/size change.
 */
export const PopkornView = forwardRef<PopkornViewRef, PopkornViewProps>(
  function PopkornView(
    {
      source,
      width,
      height,
      autoplay = true,
      loop = false,
      paused,
      onStateChange,
      onMachineEvent,
      onError,
    },
    ref,
  ) {
    const viewRef = useRef<SkiaPictureView>(null);
    const loopRef = useRef<RenderLoop | null>(null);
    // Active viewport for mapping touches (scene <- device inverse).
    const vpRef = useRef<Viewport | null>(null);

    // Event-out handlers read through refs so changing them never rebuilds the scene.
    const onStateChangeRef = useRef(onStateChange);
    const onMachineEventRef = useRef(onMachineEvent);
    onStateChangeRef.current = onStateChange;
    onMachineEventRef.current = onMachineEvent;
    const onErrorRef = useRef(onError);
    onErrorRef.current = onError;

    // `paused` wins when given; otherwise `autoplay: false` starts paused.
    const wantPaused = paused ?? !autoplay;

    // biome-ignore lint/correctness/useExhaustiveDependencies: wantPaused is init-only; runtime toggles use the pause effect below.
    useEffect(() => {
      const built = buildScene(source, onErrorRef.current);
      if (!built) return;
      const { ast, root } = built;
      const sceneW = ast.canvas?.width ?? width;
      const sceneH = ast.canvas?.height ?? height;

      const renderer = new SkiaRenderer(Skia, { width, height });
      const rl = new RenderLoop(renderer);
      rl.setScene(root);
      rl.setSceneSize(sceneW, sceneH);
      rl.setLoop(loop);
      const vp = computeViewport(sceneW, sceneH, width, height, 1, "contain");
      vpRef.current = vp;
      rl.setViewport(viewportMatrix(vp));
      rl.getVariableResolver().setVariables(ast.variables);
      if (ast.canvas?.background) rl.setBackgroundColor(ast.canvas.background);
      // Machine transitions/emits -> host props.
      rl.setMachineEventCallback(
        makeMachineEventCallback(() => ({
          onStateChange: onStateChangeRef.current,
          onMachineEvent: onMachineEventRef.current,
        })),
      );
      loopRef.current = rl;

      const bounds = Skia.XYWHRect(0, 0, width, height);
      let recorder = Skia.PictureRecorder();

      // PictureRecorder is single-use, so each frame gets a fresh one.
      const bind = () => {
        recorder = Skia.PictureRecorder();
        renderer.setCanvas(recorder.beginRecording(bounds));
      };

      bind();
      // Hand each recorded frame to the native view without touching React; an idle loop draws none.
      rl.setFrameCallback(() => {
        const api = getSkiaViewApi();
        const id = viewRef.current?.nativeId;
        if (api && id != null) {
          api.setJsiProperty(
            id,
            "picture",
            recorder.finishRecordingAsPicture(),
          );
          api.requestRedraw(id);
        }
        bind();
      });

      rl.start();
      if (wantPaused) rl.pause();

      return () => {
        rl.stop();
        loopRef.current = null;
        vpRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [source, width, height, loop]);

    // Pause/resume without teardown; touches and host calls still wake the loop.
    useEffect(() => {
      const rl = loopRef.current;
      if (!rl) return;
      if (wantPaused) rl.pause();
      else rl.resume();
    }, [wantPaused]);

    // Host API; getLoop reads through a ref, so the handle is stable.
    useImperativeHandle(ref, () => createHostApi(() => loopRef.current), []);

    // Touch -> shared cursor state; the loop derives click/pointer triggers and input(cursor.*). No hover on touch.
    const onTouch = (e: GestureResponderEvent) => {
      const rl = loopRef.current;
      const vp = vpRef.current;
      if (!rl || !vp) return;
      const { locationX, locationY } = e.nativeEvent;
      const p = touchToScene(vp, locationX, locationY);
      const cursor = rl.getInputTracker().getState().cursor;
      cursor.x = p.x;
      cursor.y = p.y;
      cursor.isDown = true;
      // Latch the press so a tap released before the next frame still produces an edge.
      cursor.pressed = true;
      rl.wake();
    };

    const onTouchEnd = () => {
      const rl = loopRef.current;
      if (!rl) return;
      rl.getInputTracker().getState().cursor.isDown = false;
      rl.wake();
    };

    return (
      <View
        style={{ width, height }}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderGrant={onTouch}
        onResponderMove={onTouch}
        onResponderRelease={onTouchEnd}
        onResponderTerminate={onTouchEnd}
      >
        {/* pointerEvents: the Skia native view swallows touches on iOS (Android
            passes them through), which starved the responder — taps must land
            on the wrapper View, which owns all input. */}
        <SkiaPictureView
          ref={viewRef}
          style={{ width, height, pointerEvents: "none" }}
        />
      </View>
    );
  },
);
