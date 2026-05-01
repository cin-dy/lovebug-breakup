import Phaser from "phaser";
import { FilesetResolver, HandLandmarker } from "@mediapipe/tasks-vision";
import "./styles.css";

type Flick = {
  start: Phaser.Math.Vector2;
  end: Phaser.Math.Vector2;
  speed: number;
};

type GameState = "start" | "tutorial" | "playing" | "ended";

type LovebugCouple = {
  container: Phaser.GameObjects.Container;
  left: Phaser.GameObjects.Sprite;
  right: Phaser.GameObjects.Sprite;
  bond: Phaser.GameObjects.Line;
  glow: Phaser.GameObjects.Image;
  aura?: Phaser.GameObjects.Image;
  vx: number;
  vy: number;
  angularVelocity: number;
  attachment: number;
  hitPoints: number;
  maxHitPoints: number;
  isStubborn: boolean;
  separated: boolean;
};

class HandTracker {
  private video = document.createElement("video");
  private landmarker?: HandLandmarker;
  private lastTips = new Map<number, { x: number; y: number; time: number }>();
  private lastFlickAt = new Map<number, number>();
  private started = false;

  async start(onStatus: (message: string) => void) {
    if (this.started) {
      onStatus("검지를 빠르게 튕겨 러브버그를 갈라놓기");
      return;
    }
    this.video.className = "camera-feed";
    this.video.autoplay = true;
    this.video.muted = true;
    this.video.playsInline = true;
    document.querySelector("#app")?.append(this.video);

    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: 1280, height: 720 },
      audio: false,
    });
    this.video.srcObject = stream;
    await this.video.play();

    onStatus("손 인식 모델을 불러오는 중");
    const vision = await FilesetResolver.forVisionTasks(
      "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm",
    );
    this.landmarker = await HandLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath:
          "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task",
        delegate: "GPU",
      },
      runningMode: "VIDEO",
      numHands: 2,
    });
    this.started = true;
    onStatus("양손 검지를 빠르게 튕겨 러브버그를 갈라놓기");
  }

  detect(width: number, height: number): { tips: Phaser.Math.Vector2[]; flicks: Flick[] } {
    if (!this.landmarker || this.video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      return { tips: [], flicks: [] };
    }

    const result = this.landmarker.detectForVideo(this.video, performance.now());
    if (result.landmarks.length === 0) {
      this.lastTips.clear();
      return { tips: [], flicks: [] };
    }

    const now = performance.now();
    const tips: Phaser.Math.Vector2[] = [];
    const flicks: Flick[] = [];
    const visibleHands = new Set<number>();

    result.landmarks.forEach((landmarks, handIndex) => {
      const indexTip = landmarks[8];
      if (!indexTip) return;

      visibleHands.add(handIndex);
      const tip = new Phaser.Math.Vector2((1 - indexTip.x) * width, indexTip.y * height);
      const lastTip = this.lastTips.get(handIndex);
      const lastFlickAt = this.lastFlickAt.get(handIndex) ?? 0;
      tips.push(tip);

      if (lastTip) {
        const previous = new Phaser.Math.Vector2(lastTip.x, lastTip.y);
        const delta = tip.clone().subtract(previous);
        const elapsed = Math.max(16, now - lastTip.time);
        const distance = delta.length();
        const speed = (distance / elapsed) * 1000;

        if (distance > 34 && speed > 980 && now - lastFlickAt > 260) {
          flicks.push({ start: previous, end: tip.clone(), speed });
          this.lastFlickAt.set(handIndex, now);
        }
      }

      this.lastTips.set(handIndex, { x: tip.x, y: tip.y, time: now });
    });

    [...this.lastTips.keys()].forEach((handIndex) => {
      if (!visibleHands.has(handIndex)) {
        this.lastTips.delete(handIndex);
      }
    });

    return { tips, flicks };
  }
}

class LovebugBreakupScene extends Phaser.Scene {
  private couples: LovebugCouple[] = [];
  private handTracker = new HandTracker();
  private fingerCursors: Phaser.GameObjects.Arc[] = [];
  private fingerTrail!: Phaser.GameObjects.Graphics;
  private state: GameState = "start";
  private score = 0;
  private timeLeft = 30;
  private nextSpawnAt = 0;
  private scoreText!: Phaser.GameObjects.Text;
  private remainingText!: Phaser.GameObjects.Text;
  private timerText!: Phaser.GameObjects.Text;
  private hintText!: Phaser.GameObjects.Text;
  private startOverlay!: Phaser.GameObjects.Container;
  private tutorialOverlay!: Phaser.GameObjects.Container;
  private tutorialTarget!: Phaser.GameObjects.Arc;
  private tutorialSuccessText!: Phaser.GameObjects.Text;
  private tutorialPassed = false;
  private resultOverlay!: Phaser.GameObjects.Container;
  private resultScoreText!: Phaser.GameObjects.Text;
  private audioContext?: AudioContext;
  private mouseStart?: { x: number; y: number; time: number };

  constructor() {
    super("LovebugBreakupScene");
  }

  create() {
    this.createTextures();
    this.createSurface();
    this.createHud();
    this.createStartScreen();
    this.createTutorialScreen();
    this.createResultScreen();
    this.bindMouseFallback();
    this.updateHud();
  }

  update(_: number, delta: number) {
    this.updateTimer(delta / 1000);
    this.updateCouples(delta / 1000);
    this.spawnDuringRound();
    const hand = this.handTracker.detect(this.scale.width, this.scale.height);

    if (hand.tips.length > 0) {
      this.drawFingerTrail(hand.tips);
      this.fingerCursors.forEach((cursor, index) => {
        const tip = hand.tips[index];
        cursor.setVisible(Boolean(tip));
        if (tip) {
          cursor.setPosition(tip.x, tip.y);
        }
      });
    } else {
      this.fingerCursors.forEach((cursor) => cursor.setVisible(false));
      this.fingerTrail.clear();
    }

    hand.flicks.forEach((flick) => {
      if (this.state === "tutorial") {
        this.tryTutorialFlick(flick);
      }
      if (this.state === "playing") {
        this.tryBreakup(flick);
      }
    });
    if (this.state === "tutorial") {
      this.animateTutorialTarget();
    }
  }

  private createTextures() {
    const bug = this.add.graphics();
    bug.lineStyle(4, 0x120f12, 1);
    bug.fillStyle(0x171013, 1);
    bug.fillEllipse(31, 69, 29, 84);
    bug.fillStyle(0x2d2d2d, 1);
    bug.fillEllipse(47, 69, 34, 84);
    bug.lineStyle(4, 0x555555, 0.95);
    bug.beginPath();
    bug.arc(48, 68, 18, -1.35, 1.38);
    bug.strokePath();
    bug.fillStyle(0x100d10, 1);
    bug.fillRoundedRect(34, 18, 30, 26, 9);
    bug.lineStyle(5, 0x100d10, 1);
    bug.beginPath();
    bug.moveTo(37, 22);
    bug.lineTo(16, 0);
    bug.moveTo(58, 21);
    bug.lineTo(79, 0);
    bug.moveTo(31, 42);
    bug.lineTo(8, 21);
    bug.lineTo(2, 6);
    bug.moveTo(67, 42);
    bug.lineTo(90, 21);
    bug.lineTo(97, 6);
    bug.moveTo(29, 64);
    bug.lineTo(5, 79);
    bug.lineTo(0, 101);
    bug.moveTo(70, 64);
    bug.lineTo(94, 79);
    bug.lineTo(100, 101);
    bug.strokePath();
    bug.fillStyle(0xff173d, 1);
    bug.fillEllipse(49, 43, 40, 46);
    bug.fillStyle(0xff4962, 0.9);
    bug.fillEllipse(62, 35, 9, 17);
    bug.fillCircle(56, 57, 3);
    bug.fillStyle(0xffffff, 1);
    bug.fillEllipse(41, 26, 13, 15);
    bug.fillEllipse(58, 26, 13, 15);
    bug.fillStyle(0x101010, 1);
    bug.fillCircle(44, 27, 5);
    bug.fillCircle(55, 27, 5);
    bug.lineStyle(4, 0x100d10, 1);
    bug.beginPath();
    bug.moveTo(43, 15);
    bug.lineTo(35, -2);
    bug.lineTo(18, -20);
    bug.moveTo(56, 15);
    bug.lineTo(65, -2);
    bug.lineTo(82, -20);
    bug.strokePath();
    bug.generateTexture("lovebug", 100, 124);
    bug.destroy();

    const glow = this.add.graphics();
    glow.fillStyle(0xff74c1, 0.16);
    this.drawHeart(glow, 100, 104, 84, 0);
    glow.fillStyle(0xff5eb7, 0.27);
    this.drawHeart(glow, 100, 104, 66, 0);
    glow.fillStyle(0xff4ea7, 0.38);
    this.drawHeart(glow, 100, 104, 48, 0);
    glow.generateTexture("loveGlow", 200, 210);
    glow.destroy();

    const aura = this.add.graphics();
    aura.fillStyle(0xff005a, 0.2);
    this.drawHeart(aura, 128, 132, 112, 0);
    aura.fillStyle(0xff006f, 0.34);
    this.drawHeart(aura, 128, 132, 86, 0);
    aura.fillStyle(0xc300ff, 0.28);
    this.drawHeart(aura, 128, 132, 64, 0);
    aura.generateTexture("strongGlow", 256, 264);
    aura.destroy();

    const spark = this.add.graphics();
    spark.fillStyle(0xfff1b8, 1);
    spark.fillCircle(6, 6, 6);
    spark.generateTexture("spark", 12, 12);
    spark.destroy();
  }

  private createSurface() {
    const { width, height } = this.scale;
    this.cameras.main.setBackgroundColor("rgba(0, 0, 0, 0)");

    const cameraTint = this.add.graphics();
    cameraTint.fillStyle(0x000000, 0.18);
    cameraTint.fillRect(0, 0, width, height);

    this.add
      .text(width / 2, 24, "Lovebug Breakup", {
        fontFamily: "system-ui, sans-serif",
        fontSize: "26px",
        fontStyle: "700",
        color: "#fff8ec",
      })
      .setOrigin(0.5, 0);
  }

  private drawHeart(
    graphics: Phaser.GameObjects.Graphics,
    x: number,
    y: number,
    size: number,
    rotation: number,
  ) {
    const points: Phaser.Geom.Point[] = [];
    const cos = Math.cos(rotation);
    const sin = Math.sin(rotation);

    for (let i = 0; i < 32; i += 1) {
      const t = (i / 32) * Math.PI * 2;
      const rawX = 16 * Math.sin(t) ** 3;
      const rawY = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t));
      const px = rawX * (size / 18);
      const py = rawY * (size / 18);
      points.push(new Phaser.Geom.Point(x + px * cos - py * sin, y + px * sin + py * cos));
    }

    graphics.fillPoints(points, true);
  }

  private createHud() {
    this.scoreText = this.add.text(18, 18, "", {
      fontSize: "18px",
      fontStyle: "700",
      color: "#fff8ec",
    });
    this.remainingText = this.add.text(18, 44, "", {
      fontSize: "15px",
      color: "#f9d7b5",
    });
    this.timerText = this.add
      .text(this.scale.width - 18, 18, "", {
        fontSize: "24px",
        fontStyle: "800",
        color: "#fff8ec",
      })
      .setOrigin(1, 0);
    this.hintText = this.add
      .text(this.scale.width / 2, this.scale.height - 34, "카메라 권한을 허용해 주세요", {
        fontSize: "16px",
        fontStyle: "700",
        color: "#fff8ec",
        backgroundColor: "rgba(28, 20, 16, 0.5)",
        padding: { x: 12, y: 7 },
      })
      .setOrigin(0.5);

    this.fingerTrail = this.add.graphics().setDepth(20);
    this.fingerCursors = [
      this.add.circle(0, 0, 13, 0xfff1b8, 0.95).setDepth(21),
      this.add.circle(0, 0, 13, 0xff7bc4, 0.95).setDepth(21),
    ];
    this.fingerCursors[0].setStrokeStyle(3, 0x6f301d, 0.9).setVisible(false);
    this.fingerCursors[1].setStrokeStyle(3, 0x7a1749, 0.9).setVisible(false);
  }

  private createStartScreen() {
    const { width, height } = this.scale;
    const dim = this.add.rectangle(width / 2, height / 2, width, height, 0x07170f, 0.68);
    const title = this.add
      .text(width / 2, height * 0.28, "LOVEBUG BREAKUP", {
        fontSize: width < 420 ? "26px" : "34px",
        fontStyle: "900",
        color: "#fff8ec",
      })
      .setOrigin(0.5);
    const subtitle = this.add
      .text(width / 2, height * 0.36, "양손으로 30초 동안 커플을 최대한 많이 이별시키기", {
        fontSize: width < 420 ? "15px" : "17px",
        fontStyle: "700",
        color: "#ffd0e7",
        align: "center",
        wordWrap: { width: width * 0.82 },
      })
      .setOrigin(0.5);
    const button = this.add
      .rectangle(width / 2, height * 0.52, 178, 54, 0xff4fa2, 1)
      .setStrokeStyle(3, 0xffd0e7, 1)
      .setInteractive({ useHandCursor: true });
    const buttonText = this.add
      .text(width / 2, height * 0.52, "START", {
        fontSize: "22px",
        fontStyle: "900",
        color: "#ffffff",
      })
      .setOrigin(0.5);
    const note = this.add
      .text(width / 2, height * 0.64, "시작 전에 튕기기 감각을 한 번 연습해요", {
        fontSize: "15px",
        color: "#fff8ec",
        align: "center",
        wordWrap: { width: width * 0.8 },
      })
      .setOrigin(0.5);

    button.on("pointerup", () => this.startTutorial());
    this.startOverlay = this.add.container(0, 0, [dim, title, subtitle, button, buttonText, note]);
    this.startOverlay.setDepth(100);
  }

  private createTutorialScreen() {
    const { width, height } = this.scale;
    const dim = this.add.rectangle(width / 2, height / 2, width, height, 0x07170f, 0.5);
    this.tutorialTarget = this.add.circle(width / 2, height * 0.48, 54, 0xff4fa2, 0.28);
    this.tutorialTarget.setStrokeStyle(5, 0xffd0e7, 0.95);
    const targetCore = this.add.circle(width / 2, height * 0.48, 16, 0xfff1b8, 0.95);
    const title = this.add
      .text(width / 2, height * 0.24, "TUTORIAL", {
        fontSize: width < 420 ? "30px" : "34px",
        fontStyle: "900",
        color: "#fff8ec",
      })
      .setOrigin(0.5);
    const body = this.add
      .text(width / 2, height * 0.34, "양손 검지 중 아무 손이나\n타깃을 빠르게 휙 스쳐보세요", {
        fontSize: width < 420 ? "16px" : "18px",
        fontStyle: "800",
        color: "#ffd0e7",
        align: "center",
        lineSpacing: 8,
        wordWrap: { width: width * 0.84 },
      })
      .setOrigin(0.5);
    this.tutorialSuccessText = this.add
      .text(width / 2, height * 0.62, "마우스로도 드래그 테스트 가능", {
        fontSize: "15px",
        fontStyle: "700",
        color: "#fff8ec",
      })
      .setOrigin(0.5);
    const skipButton = this.add
      .rectangle(width / 2, height * 0.76, 154, 44, 0x2a1b25, 0.92)
      .setStrokeStyle(2, 0xff9aca, 0.9)
      .setInteractive({ useHandCursor: true });
    const skipText = this.add
      .text(width / 2, height * 0.76, "SKIP", {
        fontSize: "17px",
        fontStyle: "900",
        color: "#fff8ec",
      })
      .setOrigin(0.5);

    skipButton.on("pointerup", () => this.startRound());
    this.tutorialOverlay = this.add.container(0, 0, [
      dim,
      this.tutorialTarget,
      targetCore,
      title,
      body,
      this.tutorialSuccessText,
      skipButton,
      skipText,
    ]);
    this.tutorialOverlay.setDepth(100).setVisible(false);
  }

  private createResultScreen() {
    const { width, height } = this.scale;
    const dim = this.add.rectangle(width / 2, height / 2, width, height, 0x07170f, 0.72);
    const title = this.add
      .text(width / 2, height * 0.28, "RESULT", {
        fontSize: "36px",
        fontStyle: "900",
        color: "#fff8ec",
      })
      .setOrigin(0.5);
    const label = this.add
      .text(width / 2, height * 0.39, "최종 점수", {
        fontSize: "17px",
        fontStyle: "700",
        color: "#ffd0e7",
      })
      .setOrigin(0.5);
    this.resultScoreText = this.add
      .text(width / 2, height * 0.47, "0", {
        fontSize: "52px",
        fontStyle: "900",
        color: "#ff5eb7",
      })
      .setOrigin(0.5);
    const button = this.add
      .rectangle(width / 2, height * 0.62, 190, 52, 0xff4fa2, 1)
      .setStrokeStyle(3, 0xffd0e7, 1)
      .setInteractive({ useHandCursor: true });
    const buttonText = this.add
      .text(width / 2, height * 0.62, "RESTART", {
        fontSize: "20px",
        fontStyle: "900",
        color: "#ffffff",
      })
      .setOrigin(0.5);

    button.on("pointerup", () => this.startRound());
    this.resultOverlay = this.add.container(0, 0, [dim, title, label, this.resultScoreText, button, buttonText]);
    this.resultOverlay.setDepth(101).setVisible(false);
  }

  private startRound() {
    this.ensureAudioReady();
    this.destroyCouples();
    this.score = 0;
    this.timeLeft = 30;
    this.nextSpawnAt = this.time.now + 900;
    this.state = "playing";
    this.startOverlay.setVisible(false);
    this.tutorialOverlay.setVisible(false);
    this.resultOverlay.setVisible(false);
    this.spawnCouples();
    this.bootHandTracking();
    this.pulseHint("양손 검지를 빠르게 튕겨 러브버그를 갈라놓기");
    this.updateHud();
  }

  private startTutorial() {
    this.ensureAudioReady();
    this.destroyCouples();
    this.state = "tutorial";
    this.tutorialPassed = false;
    this.startOverlay.setVisible(false);
    this.resultOverlay.setVisible(false);
    this.tutorialOverlay.setVisible(true);
    this.tutorialSuccessText.setText("마우스로도 드래그 테스트 가능");
    this.bootHandTracking();
    this.pulseHint("타깃을 빠르게 휙 스쳐보세요");
  }

  private destroyCouples() {
    this.tweens.killAll();
    this.couples.forEach((couple) => {
      if (couple.container.active) {
        couple.container.destroy();
      }
      if (couple.left.active) {
        couple.left.destroy();
      }
      if (couple.right.active) {
        couple.right.destroy();
      }
    });
    this.couples = [];
  }

  private spawnCouples() {
    for (let i = 0; i < 7; i += 1) {
      this.spawnCouple(i);
    }
  }

  private spawnCouple(index = this.couples.length) {
    const x = Phaser.Math.Between(90, this.scale.width - 90);
    const y = Phaser.Math.Between(110, this.scale.height - 110);
    const isStubborn = Phaser.Math.Between(0, 100) < Math.min(42, 12 + (30 - this.timeLeft) * 1.1);
    this.couples.push(
      this.createCouple(x, y, Phaser.Math.FloatBetween(-Math.PI, Math.PI), index, isStubborn),
    );
  }

  private createCouple(
    x: number,
    y: number,
    rotation: number,
    index: number,
    isStubborn: boolean,
  ): LovebugCouple {
    const container = this.add.container(x, y).setRotation(rotation);
    container.setScale(0.75);
    const glow = this.add.image(0, 0, "loveGlow").setScale(isStubborn ? 1.18 : 0.9);
    const aura = isStubborn ? this.add.image(0, 0, "strongGlow").setScale(1.18) : undefined;
    const bond = this.add.line(0, 0, -8, 0, 8, 0, isStubborn ? 0xff405f : 0x2b1814, 1);
    bond.setLineWidth(isStubborn ? 9 : 7, isStubborn ? 9 : 7);
    const left = this.add.sprite(-35, 0, "lovebug").setRotation(-Math.PI / 2).setScale(0.62);
    const right = this.add.sprite(35, 0, "lovebug").setRotation(Math.PI / 2).setScale(0.62);

    if (aura) {
      container.add([glow, aura, bond, left, right]);
    } else {
      container.add([glow, bond, left, right]);
    }
    container.setDepth(5 + index);

    return {
      container,
      left,
      right,
      bond,
      glow,
      aura,
      vx: Phaser.Math.FloatBetween(-120, 120) * (isStubborn ? 1.08 : 1),
      vy: Phaser.Math.FloatBetween(-95, 95) * (isStubborn ? 1.08 : 1),
      angularVelocity: Phaser.Math.FloatBetween(-0.85, 0.85),
      attachment: isStubborn ? 1120 : 820,
      hitPoints: isStubborn ? 2 : 1,
      maxHitPoints: isStubborn ? 2 : 1,
      isStubborn,
      separated: false,
    };
  }

  private bindMouseFallback() {
    this.input.on("pointerdown", (pointer: Phaser.Input.Pointer) => {
      if (this.state !== "playing" && this.state !== "tutorial") return;
      this.mouseStart = { x: pointer.x, y: pointer.y, time: pointer.downTime };
    });

    this.input.on("pointerup", (pointer: Phaser.Input.Pointer) => {
      if (this.state !== "playing" && this.state !== "tutorial") return;
      if (!this.mouseStart) return;
      const start = new Phaser.Math.Vector2(this.mouseStart.x, this.mouseStart.y);
      const end = new Phaser.Math.Vector2(pointer.x, pointer.y);
      const duration = Math.max(16, pointer.upTime - this.mouseStart.time);
      const speed = (end.distance(start) / duration) * 1000;
      this.mouseStart = undefined;
      const flick = { start, end, speed };
      if (this.state === "tutorial") {
        this.tryTutorialFlick(flick);
      } else {
        this.tryBreakup(flick);
      }
    });
  }

  private async bootHandTracking() {
    try {
      await this.handTracker.start((message) => this.pulseHint(message));
    } catch {
      this.pulseHint("카메라를 사용할 수 없어 마우스 드래그로 테스트 중");
    }
  }

  private updateCouples(seconds: number) {
    const padding = 70;
    const bounds = {
      left: padding,
      right: this.scale.width - padding,
      top: 95,
      bottom: this.scale.height - padding,
    };

    this.couples.forEach((couple) => {
      if (couple.separated) return;
      couple.container.x += couple.vx * seconds;
      couple.container.y += couple.vy * seconds;
      couple.container.rotation += couple.angularVelocity * seconds;
      couple.left.y = Math.sin(this.time.now * 0.012 + couple.container.depth) * 3;
      couple.right.y = -couple.left.y;
      const glowBase = couple.isStubborn ? 1.18 : 0.9;
      couple.glow.setScale(glowBase + Math.sin(this.time.now * 0.008 + couple.container.depth) * 0.06);
      if (couple.aura) {
        couple.aura.setScale(1.18 + Math.sin(this.time.now * 0.01 + couple.container.depth) * 0.09);
      }

      if (couple.container.x < bounds.left || couple.container.x > bounds.right) {
        couple.vx *= -1;
      }
      if (couple.container.y < bounds.top || couple.container.y > bounds.bottom) {
        couple.vy *= -1;
      }
    });
  }

  private drawFingerTrail(tips: Phaser.Math.Vector2[]) {
    this.fingerTrail.clear();
    tips.forEach((tip, index) => {
      this.fingerTrail.lineStyle(2, index === 0 ? 0xfff1b8 : 0xff7bc4, 0.5);
      this.fingerTrail.strokeCircle(tip.x, tip.y, 25);
    });
  }

  private animateTutorialTarget() {
    const pulse = 1 + Math.sin(this.time.now * 0.008) * 0.08;
    this.tutorialTarget.setScale(pulse);
  }

  private tryTutorialFlick(flick: Flick) {
    if (this.tutorialPassed) return;

    const vector = flick.end.clone().subtract(flick.start);
    if (vector.length() < 28 || flick.speed < 760) return;

    const target = new Phaser.Math.Vector2(this.tutorialTarget.x, this.tutorialTarget.y);
    const distanceToTarget = this.distanceToSegment(target, flick.start, flick.end);
    if (distanceToTarget > 86) {
      this.pulseHint("타깃 가까이를 스쳐보세요");
      return;
    }

    this.tutorialPassed = true;
    this.tutorialTarget.setFillStyle(0xfff1b8, 0.36);
    this.tutorialSuccessText.setText("좋아요! 이제 본게임 시작");
    this.createBrokenHeart(target.x, target.y);
    this.playTiroRing(false);
    this.time.delayedCall(850, () => this.startRound());
  }

  private tryBreakup(flick: Flick) {
    if (this.state !== "playing") return;
    const vector = flick.end.clone().subtract(flick.start);
    if (vector.length() < 28 || flick.speed < 820) return;

    const direction = vector.normalize();
    let hit = false;

    this.couples.forEach((couple) => {
      if (couple.separated) return;
      const center = new Phaser.Math.Vector2(couple.container.x, couple.container.y);
      const distanceToFlick = this.distanceToSegment(center, flick.start, flick.end);

      if (distanceToFlick < 58 && flick.speed > couple.attachment) {
        hit = true;
        this.damageCouple(couple, direction, flick.speed);
      }
    });

    if (!hit && flick.speed > 920) {
      this.pulseHint("조금 더 가까이 스치기");
    }
  }

  private damageCouple(couple: LovebugCouple, direction: Phaser.Math.Vector2, speed: number) {
    couple.hitPoints -= 1;

    if (couple.hitPoints > 0) {
      this.tweens.add({
        targets: couple.container,
        x: couple.container.x + direction.x * 22,
        y: couple.container.y + direction.y * 22,
        yoyo: true,
        duration: 70,
        ease: "Sine.easeOut",
      });
      this.tweens.add({
        targets: couple.aura ?? couple.glow,
        scaleX: 1.35,
        scaleY: 1.35,
        yoyo: true,
        duration: 120,
        ease: "Sine.easeOut",
      });
      this.pulseHint("극성 커플은 한 번 더!");
      return;
    }

    this.breakup(couple, direction, speed);
  }

  private breakup(couple: LovebugCouple, direction: Phaser.Math.Vector2, speed: number) {
    couple.separated = true;
    couple.bond.destroy();
    couple.glow.destroy();
    couple.aura?.destroy();
    this.score += couple.isStubborn ? 250 : 100;

    const worldRotation = couple.container.rotation;
    const baseX = couple.container.x;
    const baseY = couple.container.y;
    const leftRotation = worldRotation + couple.left.rotation;
    const rightRotation = worldRotation + couple.right.rotation;
    const leftWorld = couple.container.getWorldTransformMatrix().transformPoint(couple.left.x, couple.left.y);
    const rightWorld = couple.container.getWorldTransformMatrix().transformPoint(
      couple.right.x,
      couple.right.y,
    );

    couple.container.remove(couple.left, false);
    couple.container.remove(couple.right, false);
    couple.container.destroy();
    this.children.add(couple.left);
    this.children.add(couple.right);
    couple.left.setPosition(leftWorld.x, leftWorld.y).setRotation(leftRotation);
    couple.right.setPosition(rightWorld.x, rightWorld.y).setRotation(rightRotation);

    this.createBrokenHeart(baseX, baseY);
    this.playTiroRing(couple.isStubborn);

    const split = new Phaser.Math.Vector2(-direction.y, direction.x).scale(105);
    const travel = Math.min(320, speed * 0.2);
    this.tweens.add({
      targets: couple.left,
      x: couple.left.x - direction.x * travel - split.x,
      y: couple.left.y - direction.y * travel - split.y,
      rotation: couple.left.rotation - 6,
      alpha: 0,
      scale: 0.55,
      duration: 780,
      ease: "Cubic.easeOut",
      onComplete: () => couple.left.destroy(),
    });
    this.tweens.add({
      targets: couple.right,
      x: couple.right.x + direction.x * travel + split.x,
      y: couple.right.y + direction.y * travel + split.y,
      rotation: couple.right.rotation + 6,
      alpha: 0,
      scale: 0.55,
      duration: 780,
      ease: "Cubic.easeOut",
      onComplete: () => couple.right.destroy(),
    });

    this.cameras.main.shake(120, 0.006);
    this.updateHud();

    this.spawnDuringRound();
  }

  private updateTimer(seconds: number) {
    if (this.state !== "playing") return;

    this.timeLeft = Math.max(0, this.timeLeft - seconds);
    if (this.timeLeft === 0) {
      this.endRound();
    }
    this.updateHud();
  }

  private spawnDuringRound() {
    if (this.state !== "playing" || this.time.now < this.nextSpawnAt) return;

    const activeCount = this.couples.filter((couple) => !couple.separated).length;
    if (activeCount < 10) {
      this.spawnCouple();
      this.nextSpawnAt = this.time.now + Phaser.Math.Between(850, 1450);
      this.updateHud();
      return;
    }

    this.nextSpawnAt = this.time.now + 450;
  }

  private endRound() {
    this.state = "ended";
    this.resultScoreText.setText(`${this.score}`);
    this.resultOverlay.setVisible(true);
    this.pulseHint(`30초 종료! 최종 점수 ${this.score}`);
  }

  private createBrokenHeart(x: number, y: number) {
    const leftHalf = this.add.text(x - 4, y - 34, "♥", {
      fontSize: "38px",
      fontStyle: "700",
      color: "#f23e5f",
    });
    const rightHalf = this.add.text(x + 4, y - 34, "♥", {
      fontSize: "38px",
      fontStyle: "700",
      color: "#f23e5f",
    });
    leftHalf.setOrigin(0.7, 0.5).setCrop(0, 0, 20, 44).setDepth(30);
    rightHalf.setOrigin(0.3, 0.5).setCrop(19, 0, 22, 44).setDepth(30);

    const crack = this.add.graphics().setDepth(31);
    crack.lineStyle(3, 0xffffff, 0.95);
    crack.beginPath();
    crack.moveTo(x, y - 53);
    crack.lineTo(x - 5, y - 42);
    crack.lineTo(x + 4, y - 33);
    crack.lineTo(x - 2, y - 20);
    crack.strokePath();

    this.tweens.add({
      targets: leftHalf,
      x: x - 58,
      y: y - 70,
      rotation: -0.8,
      alpha: 0,
      duration: 760,
      ease: "Cubic.easeOut",
      onComplete: () => leftHalf.destroy(),
    });
    this.tweens.add({
      targets: rightHalf,
      x: x + 58,
      y: y - 70,
      rotation: 0.8,
      alpha: 0,
      duration: 760,
      ease: "Cubic.easeOut",
      onComplete: () => rightHalf.destroy(),
    });
    this.tweens.add({
      targets: crack,
      alpha: 0,
      duration: 360,
      onComplete: () => crack.destroy(),
    });

    for (let i = 0; i < 9; i += 1) {
      const spark = this.add.image(x, y - 28, "spark").setDepth(29);
      this.tweens.add({
        targets: spark,
        x: x + Phaser.Math.Between(-80, 80),
        y: y - Phaser.Math.Between(20, 90),
        scale: 0,
        alpha: 0,
        duration: Phaser.Math.Between(360, 700),
        ease: "Cubic.easeOut",
        onComplete: () => spark.destroy(),
      });
    }
  }

  private ensureAudioReady() {
    const AudioContextClass =
      window.AudioContext ??
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

    if (!AudioContextClass) return;

    this.audioContext ??= new AudioContextClass();
    if (this.audioContext.state === "suspended") {
      void this.audioContext.resume();
    }
  }

  private playTiroRing(isStubborn: boolean) {
    this.ensureAudioReady();
    if (!this.audioContext) return;

    const now = this.audioContext.currentTime;
    const duration = isStubborn ? 1.28 : 1.05;
    const master = this.audioContext.createGain();
    master.gain.setValueAtTime(isStubborn ? 0.13 : 0.11, now);
    master.gain.linearRampToValueAtTime(isStubborn ? 0.1 : 0.085, now + 0.22);
    master.gain.exponentialRampToValueAtTime(0.0008, now + duration + 0.34);
    master.connect(this.audioContext.destination);

    const oscillator = this.audioContext.createOscillator();
    const wobble = this.audioContext.createOscillator();
    const wobbleGain = this.audioContext.createGain();
    const toneGain = this.audioContext.createGain();
    oscillator.type = "sawtooth";
    oscillator.frequency.setValueAtTime(isStubborn ? 410 : 360, now);
    oscillator.frequency.exponentialRampToValueAtTime(isStubborn ? 145 : 118, now + duration);
    wobble.type = "sine";
    wobble.frequency.setValueAtTime(23, now);
    wobble.frequency.exponentialRampToValueAtTime(7, now + duration);
    wobbleGain.gain.setValueAtTime(26, now);
    wobbleGain.gain.exponentialRampToValueAtTime(5, now + duration);
    toneGain.gain.setValueAtTime(0.001, now);
    toneGain.gain.exponentialRampToValueAtTime(0.2, now + 0.04);
    toneGain.gain.linearRampToValueAtTime(0.12, now + duration * 0.45);
    toneGain.gain.exponentialRampToValueAtTime(0.0008, now + duration + 0.28);
    wobble.connect(wobbleGain);
    wobbleGain.connect(oscillator.frequency);
    oscillator.connect(toneGain);
    toneGain.connect(master);
    oscillator.start(now);
    wobble.start(now);
    oscillator.stop(now + duration + 0.34);
    wobble.stop(now + duration + 0.34);

    const bufferSize = Math.floor(this.audioContext.sampleRate * (duration + 0.3));
    const noiseBuffer = this.audioContext.createBuffer(1, bufferSize, this.audioContext.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i += 1) {
      const progress = i / bufferSize;
      data[i] = (Math.random() * 2 - 1) * (1 - progress) ** 1.8;
    }

    const noise = this.audioContext.createBufferSource();
    const noiseGain = this.audioContext.createGain();
    const filter = this.audioContext.createBiquadFilter();
    noise.buffer = noiseBuffer;
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(1300, now);
    filter.frequency.exponentialRampToValueAtTime(220, now + duration + 0.2);
    noiseGain.gain.setValueAtTime(0.001, now);
    noiseGain.gain.exponentialRampToValueAtTime(isStubborn ? 0.28 : 0.22, now + 0.06);
    noiseGain.gain.linearRampToValueAtTime(isStubborn ? 0.18 : 0.14, now + duration * 0.5);
    noiseGain.gain.exponentialRampToValueAtTime(0.0008, now + duration + 0.28);
    noise.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(master);
    noise.start(now + 0.02);
    noise.stop(now + duration + 0.3);
  }

  private distanceToSegment(
    point: Phaser.Math.Vector2,
    start: Phaser.Math.Vector2,
    end: Phaser.Math.Vector2,
  ) {
    const segment = end.clone().subtract(start);
    const lengthSquared = segment.lengthSq();
    if (lengthSquared === 0) return point.distance(start);

    const t = Phaser.Math.Clamp(point.clone().subtract(start).dot(segment) / lengthSquared, 0, 1);
    const projection = start.clone().add(segment.scale(t));
    return point.distance(projection);
  }

  private updateHud() {
    const remaining = this.couples.filter((couple) => !couple.separated).length;
    this.scoreText.setText(`점수 ${this.score}`);
    this.remainingText.setText(`남은 커플 ${remaining}`);
    this.timerText.setText(`${Math.ceil(this.timeLeft)}초`);
    this.timerText.setColor(this.timeLeft <= 5 ? "#ff5c72" : "#fff8ec");
  }

  private pulseHint(message: string) {
    this.hintText.setText(message);
    this.tweens.killTweensOf(this.hintText);
    this.hintText.setScale(1);
    this.tweens.add({
      targets: this.hintText,
      scale: 1.07,
      yoyo: true,
      duration: 120,
      ease: "Sine.easeOut",
    });
  }
}

new Phaser.Game({
  type: Phaser.AUTO,
  parent: "app",
  backgroundColor: "rgba(0, 0, 0, 0)",
  transparent: true,
  scale: {
    mode: Phaser.Scale.RESIZE,
    autoCenter: Phaser.Scale.CENTER_BOTH,
    width: window.innerWidth,
    height: window.innerHeight,
  },
  scene: LovebugBreakupScene,
});
