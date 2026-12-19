/*
 * Hogwarts 3D
 *
 * The 3D view is an original, procedural fan reconstruction. It borrows the
 * public atlas' room names and regions so the 2D and 3D experiences stay in
 * sync, while every mesh and material is generated in the browser.
 */
(function () {
  "use strict";

  var root = document.getElementById("h3d-stage");
  var canvas = document.getElementById("h3d-canvas");
  if (!root || !canvas) return;

  var viewport = root;
  var statusNode = document.getElementById("h3d-status");
  var titleNode = document.getElementById("h3d-location-title");
  var descriptionNode = document.getElementById("h3d-location-description");
  var sourceNode = document.getElementById("h3d-location-source");
  var hudNode = document.getElementById("h3d-hud-label");
  var toastNode = document.getElementById("h3d-toast");
  var modeHintNode = document.getElementById("h3d-mode-hint");
  var coordinatesNode = document.getElementById("h3d-coordinates");
  var playerDotNode = document.getElementById("h3d-player-dot");
  var reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var toastTimer = 0;

  function showFallback(message) {
    viewport.classList.add("is-fallback");
    if (statusNode) {
      statusNode.textContent = message || "WebGL unavailable · illustrated fallback";
      statusNode.parentElement.setAttribute("data-state", "fallback");
    }
  }

  function isWebGLAvailable() {
    try {
      var probe = document.createElement("canvas");
      return !!(window.WebGLRenderingContext &&
        (probe.getContext("webgl") || probe.getContext("experimental-webgl")));
    } catch (error) {
      return false;
    }
  }

  if (!isWebGLAvailable()) {
    showFallback("WebGL unavailable · illustrated fallback");
    return;
  }

  bootstrap();

  async function bootstrap() {
    try {
      var three = await import("/assets/vendor/three/three.module.min.js");
      var controlsModule = await import("/assets/vendor/three/examples/jsm/controls/OrbitControls.js");
      var pointerModule = await import("/assets/vendor/three/examples/jsm/controls/PointerLockControls.js");
      createExperience(three, controlsModule.OrbitControls, pointerModule.PointerLockControls);
    } catch (error) {
      console.error("Hogwarts 3D could not load", error);
      showFallback("3D library unavailable · illustrated fallback");
    }
  }

  function createExperience(THREE, OrbitControls, PointerLockControls) {
    var scene = new THREE.Scene();
    scene.background = new THREE.Color(0x09151b);
    scene.fog = new THREE.FogExp2(0x0b171d, 0.0043);

    var camera = new THREE.PerspectiveCamera(45, 1, 0.1, 650);
    camera.position.set(74, 54, 96);

    var renderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, alpha: false, powerPreference: "high-performance" });
    } catch (error) {
      showFallback("WebGL renderer unavailable · illustrated fallback");
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;

    var orbitControls = new OrbitControls(camera, canvas);
    orbitControls.enableDamping = true;
    orbitControls.dampingFactor = 0.075;
    orbitControls.enablePan = true;
    orbitControls.screenSpacePanning = false;
    orbitControls.minDistance = 10;
    orbitControls.maxDistance = 420;
    orbitControls.maxPolarAngle = Math.PI / 2.04;
    orbitControls.target.set(0, 17, 0);
    orbitControls.autoRotate = false;
    orbitControls.autoRotateSpeed = 0.38;

    var pointerControls = new PointerLockControls(camera, canvas);
    var viewMode = "walk";
    var movement = { forward: false, backward: false, left: false, right: false };
    var playerPosition = new THREE.Vector3(0, 5.6, 66);
    var playerSpeed = 15;
    var walkBounds = { minX: -108, maxX: 108, minZ: -72, maxZ: 78, minY: 5.6, maxY: 5.6 };
    camera.position.copy(playerPosition);
    camera.lookAt(0, 5.8, 18);
    orbitControls.enabled = false;

    var palette = {
      stone: 0x697471,
      stoneLight: 0x87908b,
      stoneDark: 0x3d4949,
      roof: 0x182a2d,
      roofBlue: 0x203b42,
      wood: 0x503b2d,
      timber: 0x2a201b,
      plaster: 0x7c7467,
      path: 0x8a8975,
      grass: 0x23382f,
      grassLight: 0x355345,
      lake: 0x113747,
      lakeEdge: 0x28566a,
      warm: 0xe4b85f,
      candle: 0xffdca0,
      red: 0x891d2a,
      gold: 0xd4b35d,
      blue: 0x2c4f76,
      green: 0x3c6a4b,
      yellow: 0xb18a36,
      purple: 0x6b4f86,
      paper: 0xc8b994,
      iron: 0x232e30
    };

    function makeMaterial(color, options) {
      options = options || {};
      return new THREE.MeshStandardMaterial(Object.assign({
        color: color,
        roughness: options.roughness == null ? 0.82 : options.roughness,
        metalness: options.metalness == null ? 0.04 : options.metalness,
        flatShading: !!options.flatShading
      }, options.emissive ? { emissive: options.emissive, emissiveIntensity: options.emissiveIntensity || 1 } : {}));
    }

    var materials = {
      stone: makeMaterial(palette.stone),
      stoneLight: makeMaterial(palette.stoneLight),
      stoneDark: makeMaterial(palette.stoneDark),
      roof: makeMaterial(palette.roof, { roughness: 0.94 }),
      roofBlue: makeMaterial(palette.roofBlue, { roughness: 0.92 }),
      wood: makeMaterial(palette.wood),
      timber: makeMaterial(palette.timber),
      plaster: makeMaterial(palette.plaster),
      grass: makeMaterial(palette.grass, { flatShading: true }),
      grassLight: makeMaterial(palette.grassLight, { flatShading: true }),
      path: makeMaterial(palette.path, { roughness: 1 }),
      warmWindow: makeMaterial(0x9b6a2a, { emissive: palette.warm, emissiveIntensity: 1.7 }),
      candle: makeMaterial(palette.candle, { emissive: palette.candle, emissiveIntensity: 2.2 }),
      iron: makeMaterial(palette.iron, { metalness: 0.4, roughness: 0.55 }),
      paper: makeMaterial(palette.paper),
      water: new THREE.MeshPhysicalMaterial({ color: palette.lake, roughness: 0.18, metalness: 0.15, transparent: true, opacity: 0.88, transmission: 0.02 })
    };

    var world = new THREE.Group();
    world.name = "Hogwarts grounds and village";
    scene.add(world);
    var castleGroup = new THREE.Group();
    var groundsGroup = new THREE.Group();
    var villageGroup = new THREE.Group();
    castleGroup.name = "castle";
    groundsGroup.name = "grounds";
    villageGroup.name = "hogsmeade";
    world.add(groundsGroup, castleGroup, villageGroup);

    var interiorRoot = new THREE.Group();
    interiorRoot.name = "castle interiors";
    interiorRoot.visible = false;
    scene.add(interiorRoot);
    var interiorGroups = {};
    var pickables = [];
    var layerGroups = { castle: castleGroup, grounds: groundsGroup, hogsmeade: villageGroup };
    var layerState = { castle: true, grounds: true, hogsmeade: true };

    function mesh(geometry, material, parent, position, options) {
      options = options || {};
      var object = new THREE.Mesh(geometry, material);
      if (position) object.position.set(position[0] || 0, position[1] || 0, position[2] || 0);
      if (options.rotation) object.rotation.set(options.rotation[0] || 0, options.rotation[1] || 0, options.rotation[2] || 0);
      if (options.scale) object.scale.set(options.scale[0] || 1, options.scale[1] || 1, options.scale[2] || 1);
      object.castShadow = options.castShadow !== false;
      object.receiveShadow = options.receiveShadow !== false;
      if (options.name) object.name = options.name;
      if (options.location) object.userData.location = options.location;
      parent.add(object);
      if (options.interactive) pickables.push(object);
      return object;
    }

    function box(width, height, depth, material, parent, position, options) {
      return mesh(new THREE.BoxGeometry(width, height, depth), material, parent, position, options);
    }

    function cylinder(radiusTop, radiusBottom, height, segments, material, parent, position, options) {
      return mesh(new THREE.CylinderGeometry(radiusTop, radiusBottom, height, segments || 12), material, parent, position, options);
    }

    function cone(radius, height, segments, material, parent, position, options) {
      return mesh(new THREE.ConeGeometry(radius, height, segments || 8), material, parent, position, options);
    }

    function tagInteractive(group, location) {
      group.userData.location = location;
      group.traverse(function (object) {
        if (object.isMesh) {
          object.userData.location = location;
          pickables.push(object);
        }
      });
    }

    function addWindow(parent, x, y, z, width, height, rotation) {
      return box(width || 0.75, height || 1.65, 0.1, materials.warmWindow, parent, [x, y, z], {
        rotation: rotation || [0, 0, 0], castShadow: false, receiveShadow: false
      });
    }

    function addBattlements(parent, width, depth, y, material) {
      material = material || materials.stoneLight;
      var countX = Math.max(2, Math.floor(width / 3));
      var countZ = Math.max(2, Math.floor(depth / 3));
      for (var x = -width / 2 + 1.1; x < width / 2; x += width / countX) {
        box(0.9, 1.5, 0.9, material, parent, [x, y, -depth / 2 + 0.25]);
        box(0.9, 1.5, 0.9, material, parent, [x, y, depth / 2 - 0.25]);
      }
      for (var z = -depth / 2 + 1.1; z < depth / 2; z += depth / countZ) {
        box(0.9, 1.5, 0.9, material, parent, [-width / 2 + 0.25, y, z]);
        box(0.9, 1.5, 0.9, material, parent, [width / 2 - 0.25, y, z]);
      }
    }

    function addGableRoof(parent, width, depth, height, material, y, rotationY) {
      var roof = cone(Math.max(width, depth) * 0.72, height, 4, material || materials.roof, parent, [0, y, 0], {
        rotation: [0, rotationY == null ? Math.PI / 4 : rotationY, 0]
      });
      roof.scale.set(width / Math.max(width, depth), 1, depth / Math.max(width, depth));
      return roof;
    }

    function addFlag(parent, y, color) {
      var pole = cylinder(0.055, 0.055, 6.3, 8, materials.iron, parent, [0, y + 3.15, 0], { castShadow: false });
      var flag = mesh(new THREE.PlaneGeometry(2.3, 1.25), makeMaterial(color, { side: THREE.DoubleSide, roughness: 0.8 }), parent, [1.03, y + 4.65, 0], {
        rotation: [0, Math.PI / 2, 0], castShadow: false, receiveShadow: false
      });
      flag.userData.wave = Math.random() * 4;
      return { pole: pole, flag: flag };
    }

    function createTower(x, z, height, radius, options) {
      options = options || {};
      var group = new THREE.Group();
      group.position.set(x, 0, z);
      group.name = options.name || "Tower";
      castleGroup.add(group);
      cylinder(radius * 0.98, radius, height, 14, options.material || materials.stone, group, [0, height / 2, 0], { name: group.name + " stonework" });
      cylinder(radius * 1.06, radius * 1.03, 1.4, 14, materials.stoneLight, group, [0, height + 0.35, 0]);
      cone(radius * 1.22, Math.max(6, height * 0.22), 8, options.roof || materials.roof, group, [0, height + Math.max(6, height * 0.22) / 2 + 0.75, 0]);
      for (var row = 0; row < Math.max(2, Math.floor(height / 11)); row++) {
        addWindow(group, 0, 6 + row * 8.2, -radius - 0.05, Math.max(0.58, radius * 0.35), 2.1);
        addWindow(group, radius + 0.05, 6 + row * 8.2, 0, 2.1, Math.max(0.58, radius * 0.35), [0, Math.PI / 2, 0]);
      }
      addBattlements(group, radius * 1.8, radius * 1.8, height + 1.1, materials.stoneLight);
      if (options.flag) addFlag(group, height + 2.1, options.flag);
      tagInteractive(group, "castle");
      return group;
    }

    function createCastle() {
      var group = castleGroup;
      group.position.set(0, 0, 0);
      box(40, 23, 33, materials.stone, group, [0, 12, 0], { name: "Central keep", location: "castle", interactive: true });
      box(53, 15, 18, materials.stoneLight, group, [0, 8, 20], { name: "Great Hall wing", location: "castle", interactive: true });
      box(22, 9, 37, materials.stoneDark, group, [32, 5, 5], { name: "East annex", location: "castle", interactive: true });
      addGableRoof(group, 40, 33, 10, materials.roofBlue, 28, Math.PI / 4);
      addGableRoof(group, 53, 18, 6, materials.roof, 17, Math.PI / 4);
      addBattlements(group, 40, 33, 24.2, materials.stoneLight);
      addBattlements(group, 53, 18, 16.2, materials.stoneLight);

      var rows = [8, 15, 21];
      rows.forEach(function (y) {
        [-14, -7, 0, 7, 14].forEach(function (x) { addWindow(group, x, y, -16.65, 1.25, 2.75); });
        [-13, -5, 3, 11, 19].forEach(function (x) { addWindow(group, x, y, 29.05, 1.25, 2.4); });
      });
      [-5, 4, 13].forEach(function (z) { addWindow(group, 20.15, 9, z, 2.4, 2.2, [0, Math.PI / 2, 0]); });

      var towerData = [
        [-22, -17, 37, 6.4, { name: "West tower", flag: palette.red }],
        [22, -15, 47, 7.4, { name: "East tower", flag: palette.blue, roof: materials.roofBlue }],
        [-27, 18, 30, 5.4, { name: "Southwest turret", flag: palette.green }],
        [27, 22, 33, 5.5, { name: "Southeast turret", flag: palette.yellow }],
        [3, 9, 57, 6.6, { name: "North tower", flag: palette.purple }]
      ];
      towerData.forEach(function (item) { createTower(item[0], item[1], item[2], item[3], item[4]); });

      // Great Hall entrance and the stone bridge keep the exterior tied to the original gate scene.
      box(4, 9, 3, materials.stoneDark, group, [-7, 5.5, 29.4], { name: "Great Hall doorway" });
      box(4, 9, 3, materials.stoneDark, group, [7, 5.5, 29.4], { name: "Great Hall doorway" });
      box(18, 2.7, 3.2, materials.stoneLight, group, [0, 10.1, 29.4], { name: "Entrance arch" });
      box(15, 1.2, 62, materials.path, group, [0, 0.25, 51], { name: "Cobbled bridge", location: "castle", interactive: true });
      for (var i = -25; i <= 25; i += 8) box(15.5, 0.18, 0.35, materials.stoneDark, group, [0, 0.9, 51 + i], { castShadow: false, receiveShadow: true });
      [-8, 8].forEach(function (x) { box(1.1, 4, 1.1, materials.stoneLight, group, [x, 2, 26], { name: "bridge parapet" }); });
      box(1, 4, 52, materials.stoneLight, group, [-8, 2, 51], { name: "bridge parapet" });
      box(1, 4, 52, materials.stoneLight, group, [8, 2, 51], { name: "bridge parapet" });

      // Courtyard details, lanterns, and a fountain give the keep a readable human scale.
      box(32, 0.35, 22, materials.path, group, [0, 0.45, 10], { name: "Inner courtyard" });
      cylinder(4.4, 4.4, 0.75, 16, materials.stoneLight, group, [0, 1, 10]);
      cylinder(2.5, 2.5, 0.45, 16, materials.water, group, [0, 1.55, 10]);
      cylinder(0.35, 0.55, 3.4, 10, materials.stoneLight, group, [0, 3.4, 10]);
      for (var lantern = 0; lantern < 8; lantern++) {
        var angle = lantern / 8 * Math.PI * 2;
        var lx = Math.cos(angle) * 13;
        var lz = 10 + Math.sin(angle) * 8;
        cylinder(0.2, 0.28, 2.8, 8, materials.iron, group, [lx, 2.6, lz]);
        cylinder(0.18, 0.18, 0.42, 8, materials.candle, group, [lx, 4.15, lz], { castShadow: false });
        var light = new THREE.PointLight(palette.warm, 1.2, 12, 2);
        light.position.set(lx, 4.3, lz);
        group.add(light);
      }

      var label = makeLabel("HOGWARTS CASTLE", palette.gold, 15, 3.2);
      label.position.set(0, 69, 0);
      group.add(label);
      tagInteractive(group, "castle");
    }

    function createTerrain() {
      var geometry = new THREE.PlaneGeometry(220, 160, 28, 22);
      var positions = geometry.attributes.position;
      for (var i = 0; i < positions.count; i++) {
        var x = positions.getX(i);
        var z = positions.getY(i);
        var height = Math.sin(x * 0.075) * 1.4 + Math.cos(z * 0.085) * 1.1 + Math.sin((x + z) * 0.035) * 1.6;
        positions.setZ(i, height - 1.2);
      }
      positions.needsUpdate = true;
      geometry.computeVertexNormals();
      mesh(geometry, materials.grass, groundsGroup, [0, 0, 0], { rotation: [-Math.PI / 2, 0, 0], name: "Hogwarts grounds", location: "grounds", interactive: true, receiveShadow: true, castShadow: false });

      mesh(new THREE.PlaneGeometry(90, 64, 1, 1), materials.water, groundsGroup, [-58, -0.25, 25], { rotation: [-Math.PI / 2, 0, 0], name: "Black Lake", location: "lake", interactive: true, castShadow: false });
      mesh(new THREE.PlaneGeometry(93, 67, 1, 1), makeMaterial(palette.lakeEdge, { transparent: true, opacity: 0.35, roughness: 0.2 }), groundsGroup, [-58, -0.18, 25], { rotation: [-Math.PI / 2, 0, 0], castShadow: false });
      box(12, 0.5, 4, materials.wood, groundsGroup, [-40, 0.1, -4], { name: "Boathouse", location: "lake", interactive: true });
      addGableRoof(groundsGroup, 13, 5, 4, materials.roof, 2.5, Math.PI / 4).position.set(-40, 2.6, -4);
      box(23, 0.45, 3.3, materials.wood, groundsGroup, [-77, 0.3, 29], { name: "Old pier", location: "lake", interactive: true });
      for (var pier = -84; pier <= -72; pier += 4) cylinder(0.17, 0.2, 3, 8, materials.wood, groundsGroup, [pier, -1, 29]);

      // Covered bridge and the rise to the castle approach.
      box(16, 0.55, 31, materials.path, groundsGroup, [-4, 0.45, 39], { name: "Covered bridge", location: "grounds", interactive: true });
      box(16.5, 5, 0.6, materials.wood, groundsGroup, [-4, 3, 24], { name: "Covered bridge wall" });
      box(16.5, 5, 0.6, materials.wood, groundsGroup, [-4, 3, 54], { name: "Covered bridge wall" });
      box(17, 0.55, 31, materials.wood, groundsGroup, [-4, 6, 39], { name: "Covered bridge roof" });

      // Herbology greenhouses.
      for (var greenhouse = 0; greenhouse < 3; greenhouse++) {
        var gx = 26 + greenhouse * 12;
        box(9, 5.3, 15, makeMaterial(0x4c6a68, { transparent: true, opacity: 0.44, roughness: 0.1, metalness: 0.1 }), groundsGroup, [gx, 3, 53], { name: "Greenhouse glass", location: "grounds", interactive: true });
        box(9.5, 0.25, 15.5, materials.iron, groundsGroup, [gx, 5.8, 53], { name: "Greenhouse frame" });
        for (var frame = -6; frame <= 6; frame += 4) box(0.16, 5.8, 0.16, materials.iron, groundsGroup, [gx, 3, 53 + frame], { name: "Greenhouse frame" });
      }

      // Hagrid's hut and a small paddock at the forest edge.
      cylinder(7.2, 7.4, 5.8, 10, materials.wood, groundsGroup, [-39, 3, 54], { name: "Hagrid's Hut", location: "grounds", interactive: true });
      cone(10, 5.2, 10, materials.roof, groundsGroup, [-39, 8.1, 54], { name: "Hagrid's Hut roof", location: "grounds", interactive: true });
      addWindow(groundsGroup, -39, 4.3, 46.6, 1.1, 1.5);
      cylinder(0.12, 0.12, 3.5, 8, materials.wood, groundsGroup, [-27, 1.8, 53]);
      box(24, 0.18, 0.18, materials.wood, groundsGroup, [-35, 3.2, 53]);
      box(24, 0.18, 0.18, materials.wood, groundsGroup, [-35, 1.2, 53]);

      // Quidditch pitch, stands and goal hoops.
      var pitch = new THREE.Group();
      pitch.name = "Quidditch pitch";
      pitch.position.set(52, 0, 56);
      groundsGroup.add(pitch);
      mesh(new THREE.CylinderGeometry(20, 20, 0.18, 32), materials.grassLight, pitch, [0, 0.12, 0], { rotation: [0, 0, 0], name: "Quidditch pitch", location: "grounds", interactive: true });
      box(40, 0.12, 1.1, materials.path, pitch, [0, 0.26, -18]);
      box(40, 0.12, 1.1, materials.path, pitch, [0, 0.26, 18]);
      [-1, 0, 1].forEach(function (lane) {
        var hoopZ = lane * 9;
        cylinder(0.13, 0.13, 8.5, 8, materials.iron, pitch, [0, 4.35, hoopZ]);
        mesh(new THREE.TorusGeometry(1.7, 0.16, 8, 16), materials.gold, pitch, [0, 8.1, hoopZ], { rotation: [Math.PI / 2, 0, 0], name: "Goal hoop" });
      });
      box(5, 4, 30, materials.wood, pitch, [-25, 2.2, 0], { name: "Quidditch stands" });
      for (var stand = -12; stand <= 12; stand += 4) box(1.2, 0.35 + (stand + 12) * 0.05, 2.5, materials.wood, pitch, [-25, 4.2 + (stand + 12) * 0.05, stand]);
      tagInteractive(pitch, "grounds");

      // Forbidden Forest edge with tall, irregular conifers.
      for (var tree = 0; tree < 30; tree++) {
        var tx = -94 + (tree % 10) * 7 + Math.sin(tree * 2.2) * 3;
        var tz = -57 + Math.floor(tree / 10) * 10 + Math.cos(tree * 1.7) * 4;
        createTree(tx, tz, 9 + (tree % 5) * 2.2, true, groundsGroup);
      }
      var groundsLabel = makeLabel("THE GROUNDS", palette.gold, 13, 3);
      groundsLabel.position.set(-30, 28, 41);
      groundsGroup.add(groundsLabel);
    }

    function createTree(x, z, height, dark, parent) {
      var group = new THREE.Group();
      group.position.set(x, 0, z);
      parent.add(group);
      cylinder(0.45, 0.7, height * 0.42, 7, materials.wood, group, [0, height * 0.21, 0], { castShadow: true });
      cone(height * 0.17, height * 0.56, 8, dark ? materials.stoneDark : materials.grassLight, group, [0, height * 0.56, 0]);
      cone(height * 0.13, height * 0.42, 8, dark ? materials.grass : materials.grassLight, group, [0, height * 0.82, 0]);
      group.userData.location = "grounds";
      return group;
    }

    function makeLabel(text, color, width, height) {
      var labelCanvas = document.createElement("canvas");
      labelCanvas.width = 768;
      labelCanvas.height = 160;
      var context = labelCanvas.getContext("2d");
      context.clearRect(0, 0, labelCanvas.width, labelCanvas.height);
      context.fillStyle = "rgba(4, 12, 15, .72)";
      context.fillRect(10, 20, labelCanvas.width - 20, 105);
      context.strokeStyle = "rgba(218, 193, 126, .75)";
      context.lineWidth = 2;
      context.strokeRect(10, 20, labelCanvas.width - 20, 105);
      context.fillStyle = "#" + new THREE.Color(color || palette.gold).getHexString();
      context.font = "700 31px Georgia, serif";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(text, labelCanvas.width / 2, 73);
      var texture = new THREE.CanvasTexture(labelCanvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      var sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }));
      sprite.scale.set(width || 12, height || 2.7, 1);
      sprite.userData.label = true;
      return sprite;
    }

    function createVillageHouse(x, z, width, depth, height, title, roofMaterial, landmark) {
      var group = new THREE.Group();
      group.position.set(x, 0, z);
      group.name = title;
      villageGroup.add(group);
      box(width, height, depth, materials.plaster, group, [0, height / 2, 0], { name: title + " facade" });
      addGableRoof(group, width + 1.6, depth + 1.6, Math.max(3.2, height * 0.55), roofMaterial || materials.roof, height + 1.2, Math.PI / 4);
      box(width + 0.5, 0.32, 0.34, materials.timber, group, [0, height * 0.38, -depth / 2 - 0.2]);
      box(width + 0.5, 0.32, 0.34, materials.timber, group, [0, height * 0.7, -depth / 2 - 0.2]);
      box(0.32, height * 0.76, 0.35, materials.timber, group, [0, height * 0.54, -depth / 2 - 0.22]);
      box(width * 0.76, 0.24, 0.24, materials.timber, group, [0, height * 0.54, -depth / 2 - 0.26], { rotation: [0, 0, -0.35] });
      addWindow(group, -width * 0.28, height * 0.54, -depth / 2 - 0.24, 0.95, 1.45);
      addWindow(group, width * 0.28, height * 0.54, -depth / 2 - 0.24, 0.95, 1.45);
      box(1.35, height * 0.44, 0.27, materials.wood, group, [0, height * 0.22, -depth / 2 - 0.26]);
      var sign = makeLabel(title, palette.gold, Math.max(4.5, width * 0.75), 1.15);
      sign.position.set(0, height + 3.4, -depth / 2 - 0.5);
      group.add(sign);
      tagInteractive(group, "hogsmeade");
      if (landmark) {
        var lamp = new THREE.PointLight(palette.warm, 0.8, 9, 2);
        lamp.position.set(0, height * 0.65, -depth / 2 - 1.5);
        group.add(lamp);
      }
      return group;
    }

    function createHogsmeade() {
      var group = villageGroup;
      box(13, 0.25, 115, materials.path, group, [68, 0.2, -20], { name: "Hogsmeade high street", location: "hogsmeade", interactive: true });
      box(4, 0.18, 100, materials.path, group, [50, 0.24, -20]);
      var houses = [
        [58, -61, 12, 10, 8, "Zonko's", materials.roofBlue, false],
        [76, -57, 13, 11, 9, "Honeydukes", materials.roof, true],
        [91, -44, 11, 10, 7, "Gladrags", materials.roofBlue, false],
        [89, -26, 12, 11, 8, "Scribbulus", materials.roof, false],
        [88, -7, 14, 12, 9, "Dervish & Banges", materials.roofBlue, false],
        [78, 11, 13, 12, 9, "Three Broomsticks", materials.roof, true],
        [58, 18, 12, 11, 8, "Hog's Head", materials.roofBlue, true],
        [48, 0, 10, 10, 7, "Madam Puddifoot's", materials.roof, false],
        [99, 15, 10, 10, 7, "Post Office", materials.roofBlue, false]
      ];
      houses.forEach(function (data) { createVillageHouse.apply(null, data); });
      // The village square has a well and timber market stalls.
      cylinder(2.2, 2.2, 1.4, 12, materials.stoneLight, group, [70, 0.8, -20], { name: "Village square well" });
      box(0.28, 5.4, 0.28, materials.wood, group, [68, 3, -20]);
      box(0.28, 5.4, 0.28, materials.wood, group, [72, 3, -20]);
      box(5.2, 0.28, 0.28, materials.wood, group, [70, 5.4, -20]);
      for (var stall = 0; stall < 3; stall++) {
        box(5, 0.3, 3, materials.wood, group, [58 + stall * 18, 2.2, -36]);
        box(5.8, 0.22, 3.8, materials.roofBlue, group, [58 + stall * 18, 5.5, -36]);
      }
      var villageLabel = makeLabel("HOGSMEADE", palette.gold, 15, 3.2);
      villageLabel.position.set(71, 28, -22);
      group.add(villageLabel);
    }

    function roomShell(group, width, depth, height, floorMaterial) {
      box(width, 0.5, depth, floorMaterial || materials.stoneDark, group, [0, 0, 0], { name: "room floor" });
      box(width, height, 0.6, materials.stoneDark, group, [0, height / 2, -depth / 2], { name: "room back wall" });
      box(0.6, height, depth, materials.stone, group, [-width / 2, height / 2, 0], { name: "room side wall" });
      box(0.6, height, depth, materials.stone, group, [width / 2, height / 2, 0], { name: "room side wall" });
      box(width, 0.35, depth, materials.roof, group, [0, height, 0], { name: "room ceiling", castShadow: false });
      for (var beam = -width / 2 + 3; beam < width / 2; beam += 6) box(0.35, 0.6, depth, materials.wood, group, [beam, height - 0.5, 0], { name: "ceiling beam" });
    }

    function addInteriorLantern(group, x, y, z, intensity) {
      cylinder(0.2, 0.28, 1.1, 8, materials.iron, group, [x, y, z]);
      cylinder(0.15, 0.15, 0.38, 8, materials.candle, group, [x, y - 0.04, z], { castShadow: false });
      var light = new THREE.PointLight(palette.warm, intensity || 1.2, 14, 2);
      light.position.set(x, y - 0.05, z);
      group.add(light);
    }

    function createGreatHall() {
      var group = new THREE.Group();
      group.name = "Great Hall interior";
      roomShell(group, 64, 42, 25, materials.stoneDark);
      box(54, 0.4, 34, materials.paper, group, [0, 0.5, 2], { name: "Great Hall flagstone floor" });
      for (var row = 0; row < 4; row++) {
        var x = -22 + row * 15;
        box(10, 1.05, 28, materials.wood, group, [x, 4.2, 0], { name: "house table" });
        for (var seat = -10; seat <= 10; seat += 5) {
          box(1.5, 1.5, 1.5, materials.wood, group, [x - 6, 3, seat], { name: "bench" });
          box(1.5, 1.5, 1.5, materials.wood, group, [x + 6, 3, seat], { name: "bench" });
        }
      }
      var houseColors = [palette.red, palette.blue, palette.green, palette.yellow];
      houseColors.forEach(function (color, index) {
        var banner = mesh(new THREE.PlaneGeometry(4.2, 10), makeMaterial(color, { side: THREE.DoubleSide, roughness: 0.9 }), group, [-24 + index * 16, 13, -20.3], { rotation: [0, 0, 0], name: "house banner", castShadow: false });
        banner.userData.wave = index;
        box(4.4, 0.2, 0.22, materials.iron, group, [-24 + index * 16, 18, -20.5]);
      });
      for (var candle = 0; candle < 32; candle++) {
        var cx = -26 + (candle % 8) * 7.4;
        var cz = -12 + Math.floor(candle / 8) * 8;
        cylinder(0.09, 0.09, 1.15, 8, materials.candle, group, [cx, 20 + (candle % 3) * 1.2, cz], { castShadow: false });
        var point = new THREE.PointLight(palette.warm, 0.35, 7, 2);
        point.position.set(cx, 20.6 + (candle % 3) * 1.2, cz);
        group.add(point);
      }
      box(30, 3.8, 1.3, materials.stoneLight, group, [0, 3.1, 19.2], { name: "raised head table" });
      for (var h = -10; h <= 10; h += 5) box(2, 3.1, 2, materials.wood, group, [h, 2, 18.2], { name: "head table chair" });
      addInteriorLantern(group, -29, 12, -18, 1.5);
      addInteriorLantern(group, 29, 12, -18, 1.5);
      var label = makeLabel("THE GREAT HALL", palette.gold, 15, 3.2);
      label.position.set(0, 28, -20.7);
      group.add(label);
      interiorRoot.add(group);
      interiorGroups["great-hall"] = group;
    }

    function createStaircase() {
      var group = new THREE.Group();
      group.name = "Grand Staircase interior";
      roomShell(group, 38, 34, 31, materials.stoneDark);
      box(30, 0.4, 26, materials.paper, group, [0, 0.5, 2]);
      for (var step = 0; step < 13; step++) {
        var angle = step * 0.42;
        var radius = 10.8 - step * 0.16;
        var sx = Math.cos(angle) * radius;
        var sz = Math.sin(angle) * radius + 2;
        var stair = box(6.8, 0.65, 2.8, materials.stoneLight, group, [sx, 1.1 + step * 1.85, sz], { name: "moving stair" });
        stair.rotation.y = -angle;
      }
      cylinder(0.65, 0.65, 25, 12, materials.iron, group, [0, 13, 2], { name: "staircase central post" });
      for (var landing = 0; landing < 3; landing++) {
        var ly = 7 + landing * 8;
        box(29 - landing * 3, 0.7, 6, materials.stoneLight, group, [0, ly, -12 + landing * 4], { name: "stair landing" });
        for (var portrait = -11; portrait <= 11; portrait += 5.5) {
          box(3, 3.6, 0.22, materials.wood, group, [portrait, ly + 3.1, -16 + landing * 4], { name: "portrait frame" });
          box(2.3, 2.7, 0.08, makeMaterial([palette.red, palette.blue, palette.green][(portrait + landing) % 3 + 1] || palette.red, { emissive: 0x201312, emissiveIntensity: 0.15 }), group, [portrait, ly + 3.1, -16.15 + landing * 4], { name: "portrait" });
        }
      }
      addInteriorLantern(group, -15, 18, -15, 1.1);
      addInteriorLantern(group, 15, 18, -15, 1.1);
      var label = makeLabel("GRAND STAIRCASE", palette.gold, 16, 3.2);
      label.position.set(0, 34, -16.5);
      group.add(label);
      interiorRoot.add(group);
      interiorGroups.staircase = group;
    }

    function createPotions() {
      var group = new THREE.Group();
      group.name = "Potions Classroom interior";
      roomShell(group, 34, 30, 14, materials.stoneDark);
      box(26, 0.38, 23, materials.stoneLight, group, [0, 0.55, 2]);
      for (var bench = -1; bench <= 1; bench++) {
        var bx = bench * 10;
        box(7, 1.05, 19, materials.wood, group, [bx, 3.6, 2], { name: "potions workbench" });
        for (var flask = -7; flask <= 7; flask += 3.5) {
          cylinder(0.35, 0.45, 0.8, 8, makeMaterial([0x6c9080, 0x8c5a63, 0x9a7e3d][(flask + bench) % 3 + 1] || 0x6c9080, { emissive: 0x13221d, emissiveIntensity: 0.45 }), group, [bx + 1.8, 4.65, flask + 2], { name: "potion bottle" });
        }
      }
      for (var shelf = 0; shelf < 3; shelf++) {
        var sx = -12 + shelf * 12;
        box(9, 10, 0.7, materials.wood, group, [sx, 6, -12.9], { name: "ingredient shelf" });
        for (var jar = 0; jar < 12; jar++) {
          var jarMat = makeMaterial([0x7c5b38, 0x6b3e53, 0x526e55][jar % 3], { roughness: 0.65 });
          cylinder(0.25, 0.3, 0.7, 8, jarMat, group, [sx - 3 + (jar % 4) * 2, 2.8 + Math.floor(jar / 4) * 2.1, -13.35], { name: "ingredient jar" });
        }
      }
      for (var cauldron = -1; cauldron <= 1; cauldron++) {
        cylinder(1.75, 2.1, 1.8, 12, materials.iron, group, [cauldron * 10, 1.7, -4], { name: "cauldron" });
        cylinder(1.25, 1.25, 0.09, 12, makeMaterial(0x3a775d, { emissive: 0x163724, emissiveIntensity: 1.1 }), group, [cauldron * 10, 2.62, -4], { name: "potion surface", castShadow: false });
      }
      addInteriorLantern(group, -14, 8, -9, 0.85);
      addInteriorLantern(group, 14, 8, -9, 0.85);
      var label = makeLabel("POTIONS CLASSROOM", palette.gold, 18, 3.2);
      label.position.set(0, 18, -15.5);
      group.add(label);
      interiorRoot.add(group);
      interiorGroups.potions = group;
    }

    function createLibrary() {
      var group = new THREE.Group();
      group.name = "Hogwarts Library interior";
      roomShell(group, 48, 34, 17, materials.stoneDark);
      box(40, 0.4, 27, materials.paper, group, [0, 0.55, 2]);
      for (var shelf = -18; shelf <= 18; shelf += 9) {
        box(6.2, 13, 1.1, materials.wood, group, [shelf, 7, -12.8], { name: "library shelf" });
        for (var book = 0; book < 24; book++) {
          var bookColors = [0x6b3340, 0x3b5973, 0x75572d, 0x47634e, 0x67516f];
          box(0.38, 1.6 + (book % 3) * 0.25, 0.65, makeMaterial(bookColors[book % bookColors.length]), group, [shelf - 2.2 + (book % 6) * 0.88, 2.3 + Math.floor(book / 6) * 2.75, -13.43], { name: "book" });
        }
      }
      for (var desk = 0; desk < 3; desk++) {
        var dx = -13 + desk * 13;
        box(8.5, 0.7, 4.2, materials.wood, group, [dx, 3, 1], { name: "library desk" });
        box(1.3, 2.2, 1.3, materials.wood, group, [dx - 4.2, 1.5, 1]);
        box(1.3, 2.2, 1.3, materials.wood, group, [dx + 4.2, 1.5, 1]);
        addInteriorLantern(group, dx, 5.6, 1, 0.55);
        box(1.7, 0.1, 1.2, materials.paper, group, [dx, 3.45, 1], { name: "open book" });
      }
      box(19, 0.45, 0.65, materials.iron, group, [0, 12, 8], { name: "upper balcony rail" });
      addInteriorLantern(group, -20, 11, -10, 0.9);
      addInteriorLantern(group, 20, 11, -10, 0.9);
      var label = makeLabel("HOGWARTS LIBRARY", palette.gold, 17, 3.2);
      label.position.set(0, 20, -16.5);
      group.add(label);
      interiorRoot.add(group);
      interiorGroups.library = group;
    }

    function createRoomOfRequirement() {
      var group = new THREE.Group();
      group.name = "Room of Requirement interior";
      roomShell(group, 44, 34, 18, materials.stoneDark);
      box(36, 0.4, 26, materials.paper, group, [0, 0.55, 2]);
      for (var pile = 0; pile < 6; pile++) {
        var px = -15 + (pile % 3) * 15;
        var pz = -9 + Math.floor(pile / 3) * 11;
        box(7, 3.2 + (pile % 3) * 1.1, 5.5, materials.wood, group, [px, 2.1 + (pile % 3) * 0.55, pz], { name: "hidden object pile" });
        for (var item = 0; item < 5; item++) box(1.2, 0.8 + (item % 2) * 0.4, 1.1, makeMaterial([palette.red, palette.blue, palette.green, palette.gold][item % 4]), group, [px - 2.2 + item * 1.1, 4 + (item % 2), pz - 2.5], { name: "forgotten object" });
      }
      box(26, 8, 0.5, materials.wood, group, [0, 7, -16.5], { name: "tapestry wall" });
      for (var tapestry = -10; tapestry <= 10; tapestry += 5) box(3.8, 6.5, 0.12, makeMaterial([palette.red, palette.blue, palette.green, palette.yellow][(tapestry + 10) / 5 % 4]), group, [tapestry, 7, -16.8], { name: "tapestry" });
      addInteriorLantern(group, -18, 12, -12, 1);
      addInteriorLantern(group, 18, 12, -12, 1);
      var label = makeLabel("ROOM OF REQUIREMENT", palette.gold, 20, 3.2);
      label.position.set(0, 21, -17);
      group.add(label);
      interiorRoot.add(group);
      interiorGroups["room-requirement"] = group;
    }

    function createHeadmasterOffice() {
      var group = new THREE.Group();
      group.name = "Headmaster's Office interior";
      roomShell(group, 36, 30, 17, materials.stoneDark);
      box(28, 0.42, 23, materials.wood, group, [0, 0.55, 2], { name: "office parquet floor" });
      box(12, 1.1, 5.2, materials.wood, group, [0, 4.2, 4], { name: "headmaster's desk" });
      box(1.6, 3.4, 1.6, materials.wood, group, [-4.9, 2, 4], { name: "desk chair" });
      box(1.6, 3.4, 1.6, materials.wood, group, [4.9, 2, 4], { name: "desk chair" });
      for (var shelf = -13; shelf <= 13; shelf += 6.5) {
        box(4.8, 11.5, 0.85, materials.wood, group, [shelf, 6.1, -13.9], { name: "office bookshelf" });
        for (var book = 0; book < 15; book++) box(0.45, 1.8 + (book % 2) * 0.2, 0.62, makeMaterial([palette.red, palette.blue, palette.green, palette.gold][book % 4]), group, [shelf - 1.7 + (book % 5) * 0.82, 2.1 + Math.floor(book / 5) * 2.8, -14.38], { name: "office book" });
      }
      cylinder(1.9, 2.2, 0.8, 16, materials.stoneLight, group, [0, 1.5, -3], { name: "Pensieve" });
      mesh(new THREE.SphereGeometry(1.65, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2), makeMaterial(0x5b8a88, { emissive: 0x1a4745, emissiveIntensity: 0.8, transparent: true, opacity: 0.8 }), group, [0, 1.95, -3], { name: "Pensieve memory surface", castShadow: false });
      for (var portrait = -10; portrait <= 10; portrait += 5) {
        box(3.5, 4.2, 0.22, materials.wood, group, [portrait, 9.2, 14.75], { name: "headmaster portrait frame" });
        box(2.8, 3.5, 0.08, makeMaterial([palette.red, palette.blue, palette.green][(portrait + 10) / 5 % 3]), group, [portrait, 9.2, 14.6], { name: "headmaster portrait" });
      }
      addInteriorLantern(group, -15, 11, 8, 0.8);
      addInteriorLantern(group, 15, 11, 8, 0.8);
      var label = makeLabel("HEADMASTER'S OFFICE", palette.gold, 19, 3.2);
      label.position.set(0, 20, -15.7);
      group.add(label);
      interiorRoot.add(group);
      interiorGroups.headmaster = group;
    }

    function createCommonRoom() {
      var group = new THREE.Group();
      group.name = "Gryffindor Common Room interior";
      roomShell(group, 44, 32, 17, materials.stoneDark);
      box(36, 0.42, 25, materials.paper, group, [0, 0.55, 2], { name: "common room rug" });
      box(13, 10, 1.1, materials.stoneLight, group, [0, 5.2, -15.4], { name: "common room fireplace" });
      box(9, 6.5, 0.55, materials.iron, group, [0, 3.2, -14.8], { name: "fireplace opening" });
      for (var flame = 0; flame < 7; flame++) cone(0.32 + (flame % 2) * 0.12, 1.2 + (flame % 3) * 0.35, 7, materials.candle, group, [-2.8 + flame * 0.9, 3.1 + (flame % 2) * 0.3, -14.55], { castShadow: false });
      var sofaPositions = [[-12, 3, -3, 0.1], [12, 3, -3, -0.1], [-8, 3, 10, Math.PI / 2], [8, 3, 10, -Math.PI / 2]];
      sofaPositions.forEach(function (item) {
        box(8, 1.9, 3.2, materials.red, group, [item[0], item[1], item[2]], { name: "common room sofa", rotation: [0, item[3], 0] });
        box(8, 2.5, 0.55, materials.red, group, [item[0], item[1] + 1.35, item[2] + (item[3] ? 0 : -1.1)], { name: "sofa back", rotation: [0, item[3], 0] });
      });
      box(10, 0.55, 5.5, materials.wood, group, [0, 2.2, 2], { name: "common room table" });
      for (var banner = -1; banner <= 1; banner++) {
        mesh(new THREE.PlaneGeometry(4.2, 9), makeMaterial(banner === 0 ? palette.red : palette.gold, { side: THREE.DoubleSide }), group, [banner * 9, 11, 14.55], { name: "Gryffindor banner", castShadow: false });
      }
      addInteriorLantern(group, -18, 12, -9, 1.1);
      addInteriorLantern(group, 18, 12, -9, 1.1);
      var label = makeLabel("GRYFFINDOR COMMON ROOM", palette.gold, 20, 3.2);
      label.position.set(0, 20, -16.5);
      group.add(label);
      interiorRoot.add(group);
      interiorGroups["common-room"] = group;
    }

    function createAstronomyTower() {
      var group = new THREE.Group();
      group.name = "Astronomy Tower interior";
      cylinder(15, 15, 0.55, 24, materials.stoneDark, group, [0, 0.3, 0], { name: "astronomy tower floor" });
      cylinder(15.2, 15.2, 1.1, 24, materials.stoneLight, group, [0, 1.05, 0], { name: "astronomy tower parapet base" });
      var parapet = new THREE.Mesh(new THREE.TorusGeometry(15.15, 0.55, 8, 32), materials.stoneLight);
      parapet.rotation.x = Math.PI / 2;
      parapet.position.y = 3.5;
      parapet.castShadow = true;
      group.add(parapet);
      for (var block = 0; block < 20; block++) {
        var angle = block / 20 * Math.PI * 2;
        box(1.4, 2.1, 1.6, materials.stoneLight, group, [Math.cos(angle) * 15, 3.4, Math.sin(angle) * 15], { rotation: [0, -angle, 0], name: "tower crenellation" });
      }
      cylinder(0.25, 0.25, 8, 8, materials.iron, group, [0, 4.5, 0], { name: "telescope tripod" });
      cylinder(0.65, 0.65, 8, 12, materials.iron, group, [0, 8, 0], { rotation: [0, 0, -0.25], name: "astronomical telescope" });
      cylinder(0.82, 0.82, 0.18, 12, materials.stoneLight, group, [0, 4.2, 0], { name: "star chart table" });
      for (var starMap = 0; starMap < 12; starMap++) {
        var angleMap = starMap / 12 * Math.PI * 2;
        cylinder(0.11, 0.11, 0.2, 8, materials.candle, group, [Math.cos(angleMap) * 4.2, 4.45, Math.sin(angleMap) * 4.2], { castShadow: false });
      }
      var label = makeLabel("ASTRONOMY TOWER", palette.gold, 16, 3.2);
      label.position.set(0, 11, -13.8);
      group.add(label);
      interiorRoot.add(group);
      interiorGroups.astronomy = group;
    }

    function createOwlery() {
      var group = new THREE.Group();
      group.name = "Owlery interior";
      cylinder(13, 13, 0.55, 20, materials.stoneDark, group, [0, 0.3, 0], { name: "owlery floor" });
      for (var column = 0; column < 12; column++) {
        var angle = column / 12 * Math.PI * 2;
        var cx = Math.cos(angle) * 11.8;
        var cz = Math.sin(angle) * 11.8;
        cylinder(0.45, 0.55, 12, 8, materials.stone, group, [cx, 6, cz], { name: "owlery column" });
        box(3.2, 2.5, 2.4, materials.wood, group, [cx * 0.84, 9 + (column % 2) * 2, cz * 0.84], { name: "nesting box" });
      }
      for (var perch = 0; perch < 5; perch++) {
        var perchAngle = perch / 5 * Math.PI * 2;
        cylinder(0.2, 0.2, 15, 8, materials.wood, group, [Math.cos(perchAngle) * 7.5, 3.6 + perch * 1.1, Math.sin(perchAngle) * 7.5], { rotation: [0, 0, Math.PI / 2], name: "owl perch" });
      }
      for (var nest = 0; nest < 9; nest++) {
        var nestAngle = nest / 9 * Math.PI * 2;
        cylinder(0.7, 0.85, 0.75, 10, materials.paper, group, [Math.cos(nestAngle) * 7.5, 4 + (nest % 3) * 2.1, Math.sin(nestAngle) * 7.5], { name: "owl nest" });
      }
      var label = makeLabel("THE OWLERY", palette.gold, 13, 3.2);
      label.position.set(0, 15, -11.5);
      group.add(label);
      interiorRoot.add(group);
      interiorGroups.owlery = group;
    }

    function createKitchens() {
      var group = new THREE.Group();
      group.name = "House-elf kitchens interior";
      roomShell(group, 42, 30, 14, materials.stoneDark);
      box(34, 0.42, 24, materials.stoneLight, group, [0, 0.55, 2], { name: "kitchen flagstone floor" });
      for (var table = -1; table <= 1; table++) {
        var tx = table * 13;
        box(9, 1.05, 19, materials.wood, group, [tx, 3.3, 2], { name: "kitchen prep table" });
        for (var plate = -7; plate <= 7; plate += 3.5) cylinder(0.58, 0.58, 0.08, 16, materials.paper, group, [tx + 1.8, 3.9, plate + 2], { name: "plate" });
      }
      for (var oven = -1; oven <= 1; oven++) {
        var ox = oven * 12;
        box(7, 7.2, 2.1, materials.iron, group, [ox, 4.1, -12.8], { name: "copper oven" });
        box(4.2, 3.4, 0.25, materials.wood, group, [ox, 3.8, -11.65], { name: "oven mouth" });
        cylinder(1.3, 1.6, 1.5, 12, materials.iron, group, [ox, 9, -12], { name: "hanging copper pot" });
      }
      for (var pot = 0; pot < 8; pot++) {
        var potX = -16 + (pot % 4) * 10.5;
        var potZ = 9 + Math.floor(pot / 4) * 5;
        cylinder(0.7, 0.95, 1.2, 12, materials.iron, group, [potX, 4.4, potZ], { name: "copper pot" });
      }
      box(14, 7.2, 0.3, materials.wood, group, [0, 8, 14.7], { name: "fruit portrait panel" });
      for (var fruit = -5; fruit <= 5; fruit += 2.5) cylinder(0.35, 0.35, 0.22, 10, makeMaterial([palette.red, palette.gold, palette.green][(fruit + 5) % 3]), group, [fruit, 8.2, 14.35], { rotation: [Math.PI / 2, 0, 0], name: "painted fruit" });
      addInteriorLantern(group, -18, 9, -8, 0.8);
      addInteriorLantern(group, 18, 9, -8, 0.8);
      var label = makeLabel("HOUSE-ELF KITCHENS", palette.gold, 19, 3.2);
      label.position.set(0, 17, -15.7);
      group.add(label);
      interiorRoot.add(group);
      interiorGroups.kitchens = group;
    }

    createCastle();
    createTerrain();
    createHogsmeade();
    createGreatHall();
    createStaircase();
    createPotions();
    createLibrary();
    createRoomOfRequirement();
    createHeadmasterOffice();
    createCommonRoom();
    createAstronomyTower();
    createOwlery();
    createKitchens();

    var playerMarker = new THREE.Group();
    var playerRing = new THREE.Mesh(new THREE.RingGeometry(1.3, 1.55, 24), makeMaterial(palette.gold, { emissive: palette.gold, emissiveIntensity: 1.2, side: THREE.DoubleSide }));
    playerRing.rotation.x = -Math.PI / 2;
    playerMarker.add(playerRing);
    var playerArrow = new THREE.Mesh(new THREE.ConeGeometry(0.45, 1.8, 6), materials.candle);
    playerArrow.position.y = 0.65;
    playerMarker.add(playerArrow);
    playerMarker.position.copy(playerPosition);
    playerMarker.position.y = 0.45;
    scene.add(playerMarker);

    var stars = createStars();
    scene.add(stars);

    var hemi = new THREE.HemisphereLight(0x8ba4aa, 0x19211e, 1.35);
    scene.add(hemi);
    var moon = new THREE.DirectionalLight(0xc1d2dc, 2.4);
    moon.position.set(-70, 100, 35);
    moon.castShadow = true;
    moon.shadow.mapSize.set(2048, 2048);
    moon.shadow.camera.left = -140;
    moon.shadow.camera.right = 140;
    moon.shadow.camera.top = 140;
    moon.shadow.camera.bottom = -140;
    moon.shadow.camera.near = 1;
    moon.shadow.camera.far = 260;
    scene.add(moon);
    var warmFill = new THREE.PointLight(0xe3a35d, 1.4, 100, 2);
    warmFill.position.set(0, 20, 24);
    scene.add(warmFill);

    function createStars() {
      var geometry = new THREE.BufferGeometry();
      var vertices = [];
      for (var i = 0; i < 1100; i++) {
        var radius = 180 + Math.random() * 180;
        var theta = Math.random() * Math.PI * 2;
        var phi = Math.random() * Math.PI * 0.42;
        vertices.push(Math.cos(theta) * Math.sin(phi) * radius, Math.cos(phi) * radius + 30, Math.sin(theta) * Math.sin(phi) * radius);
      }
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
      var material = new THREE.PointsMaterial({ color: 0xd8d2b8, size: 0.65, sizeAttenuation: true, transparent: true, opacity: 0.62 });
      return new THREE.Points(geometry, material);
    }

    var locations = {
      castle: {
        title: "Hogwarts Castle",
        description: "The ancient keep gathers its towers around a candlelit courtyard. This procedural reconstruction keeps the same regions and scene names as the original atlas while making the connecting architecture visible.",
        source: "Atlas source · /hogwarts/castle/keep/",
        status: "Castle exterior · keep, towers and bridge",
        hud: "Hogwarts Castle",
        position: [74, 54, 96], target: [0, 18, 10], spawn: [0, 5.6, 66], kind: "world"
      },
      grounds: {
        title: "The Grounds",
        description: "The approach opens into a lake, greenhouses, a forest edge, Hagrid's hut and a compact Quidditch pitch. Every landmark uses the same geography labels as the atlas.",
        source: "Atlas source · /hogwarts/grounds/",
        status: "The grounds · lake, forest and pitch",
        hud: "The Grounds",
        position: [128, 67, 105], target: [0, 4, 28], spawn: [35, 5.6, 42], kind: "world"
      },
      hogsmeade: {
        title: "Hogsmeade",
        description: "Crooked timber houses, warm windows and a narrow high street form the village below the school. Shop names follow the original Hogsmeade atlas scenes.",
        source: "Atlas source · /hogwarts/hogsmeade/",
        status: "Hogsmeade · high street and village square",
        hud: "Hogsmeade",
        position: [120, 44, 78], target: [73, 9, -20], spawn: [72, 5.6, 38], kind: "world"
      },
      lake: {
        title: "Black Lake",
        description: "The boathouse, old pier and moonlit shore sit beside the dark water. The lake is a single navigable landmark here so the view remains legible at portfolio scale.",
        source: "Atlas source · /hogwarts/grounds/black-lake/",
        status: "Black Lake · boathouse and old pier",
        hud: "Black Lake",
        position: [-132, 43, 87], target: [-58, 0, 25], spawn: [-58, 5.6, 72], kind: "world"
      },
      "great-hall": {
        title: "The Great Hall",
        description: "Long house tables, floating candles, banners and the raised head table create a detailed study of the Great Hall interior.",
        source: "Atlas source · /hogwarts/castle/keep/ground-floor/great-hall/",
        status: "Castle interior · Great Hall",
        hud: "The Great Hall",
        position: [0, 15, 34], target: [0, 9, 0], interior: "great-hall", kind: "interior"
      },
      staircase: {
        title: "Grand Staircase",
        description: "A vertical stack of landings, portraits and moving steps turns the staircase into a navigable architectural core rather than a decorative backdrop.",
        source: "Atlas source · /hogwarts/castle/grand-staircase/",
        status: "Castle interior · Grand Staircase",
        hud: "Grand Staircase",
        position: [0, 18, 36], target: [0, 14, 2], interior: "staircase", kind: "interior"
      },
      potions: {
        title: "Potions Classroom",
        description: "Dungeons, ingredient shelves, workbenches, bottles and glowing cauldrons provide the most tactile of the classroom studies.",
        source: "Atlas source · /hogwarts/castle/dungeons/potions-classroom/",
        status: "Castle interior · Potions Classroom",
        hud: "Potions Classroom",
        position: [0, 9, 31], target: [0, 6, -1], interior: "potions", kind: "interior"
      },
      library: {
        title: "Hogwarts Library",
        description: "Tall shelves, rows of books, ladders, study desks and pools of warm light make the library a complete room rather than a single prop.",
        source: "Atlas source · /hogwarts/castle/academic-wing/first-floor/library/",
        status: "Castle interior · Hogwarts Library",
        hud: "Hogwarts Library",
        position: [0, 12, 37], target: [0, 8, 0], interior: "library", kind: "interior"
      },
      "room-requirement": {
        title: "Room of Requirement",
        description: "A flexible chamber of hidden objects, house-colored tapestries and uneven piles translates the atlas' secret-room language into a 3D study.",
        source: "Atlas source · /hogwarts/castle/academic-wing/room-of-requirement/",
        status: "Castle interior · Room of Requirement",
        hud: "Room of Requirement",
        position: [0, 13, 37], target: [0, 8, 1], interior: "room-requirement", kind: "interior"
      },
      headmaster: {
        title: "Headmaster's Office",
        description: "A circular-feeling office study with a working desk, headmaster portraits, shelves of books and a softly lit Pensieve.",
        source: "Atlas source · /hogwarts/castle/upper-keep/headmasters-office/",
        status: "Castle interior · Headmaster's Office",
        hud: "Headmaster's Office",
        position: [0, 12, 34], target: [0, 7, 1], interior: "headmaster", kind: "interior"
      },
      "common-room": {
        title: "Gryffindor Common Room",
        description: "A warm common room study with a stone fireplace, house banners, sofas, table and clustered candlelight.",
        source: "Atlas source · /hogwarts/castle/residences/gryffindor-common-room/",
        status: "Castle interior · Gryffindor Common Room",
        hud: "Gryffindor Common Room",
        position: [0, 12, 35], target: [0, 7, 1], interior: "common-room", kind: "interior"
      },
      astronomy: {
        title: "Astronomy Tower",
        description: "An open stone parapet, telescope, star-chart table and low lanterns turn the tower into a room with the sky as its ceiling.",
        source: "Atlas source · /hogwarts/castle/upper-keep/astronomy-tower/",
        status: "Castle interior · Astronomy Tower",
        hud: "Astronomy Tower",
        position: [0, 17, 36], target: [0, 5, 0], interior: "astronomy", kind: "interior"
      },
      owlery: {
        title: "The Owlery",
        description: "A circular tower with nesting boxes, tall columns and wooden perches leaves the top of the room open to the night.",
        source: "Atlas source · /hogwarts/castle/upper-keep/owlery/",
        status: "Castle interior · The Owlery",
        hud: "The Owlery",
        position: [0, 13, 35], target: [0, 7, 0], interior: "owlery", kind: "interior"
      },
      kitchens: {
        title: "House-Elf Kitchens",
        description: "Prep tables, ovens, hanging copper pots, plates and a fruit-painted panel translate the basement kitchen route into a complete working room.",
        source: "Atlas source · /hogwarts/castle/keep/ground-floor/house-elf-kitchens/",
        status: "Castle interior · House-Elf Kitchens",
        hud: "House-Elf Kitchens",
        position: [0, 10, 34], target: [0, 6, 0], interior: "kitchens", kind: "interior"
      }
    };

    var activeKey = "castle";
    var destination = {
      position: camera.position.clone(),
      target: orbitControls.target.clone()
    };
    var worldVisible = true;

    function updatePlayerMarker() {
      playerMarker.position.set(playerPosition.x, 0.45, playerPosition.z);
      playerMarker.visible = worldVisible && viewMode === "overview";
      if (coordinatesNode) {
        coordinatesNode.textContent = "X " + String(Math.round(playerPosition.x)).padStart(3, "0") + " · Z " + String(Math.round(playerPosition.z)).padStart(3, "0");
      }
      if (playerDotNode) {
        var mapX = 8 + ((playerPosition.x + 110) / 220) * 204;
        var mapY = 14 + ((playerPosition.z + 65) / 140) * 120;
        playerDotNode.setAttribute("cx", Math.max(8, Math.min(212, mapX)).toFixed(2));
        playerDotNode.setAttribute("cy", Math.max(14, Math.min(138, mapY)).toFixed(2));
      }
    }

    function setModeHint(text, locked) {
      if (!modeHintNode) return;
      modeHintNode.textContent = text;
      modeHintNode.classList.toggle("is-locked", !!locked);
    }

    function setViewMode(nextMode, announce) {
      viewMode = nextMode === "overview" ? "overview" : "walk";
      var walkButton = document.querySelector('[data-action="walk"]');
      var overviewButton = document.querySelector('[data-action="overview"]');
      if (walkButton) walkButton.setAttribute("aria-pressed", viewMode === "walk" ? "true" : "false");
      if (overviewButton) overviewButton.setAttribute("aria-pressed", viewMode === "overview" ? "true" : "false");
      if (viewMode === "walk") {
        orbitControls.enabled = false;
        orbitControls.autoRotate = false;
        camera.position.copy(playerPosition);
        setModeHint(pointerControls.isLocked ? "First-person view · WASD / arrows to walk · Esc to release" : "Click the map to enter · WASD / arrows to walk · Esc to release", pointerControls.isLocked);
        if (announce) showToast("First-person exploration enabled");
      } else {
        pointerControls.unlock();
        orbitControls.enabled = true;
        orbitControls.autoRotate = false;
        destination.position.set(220, 170, 260);
        destination.target.set(0, 0, 0);
        setModeHint("Map overview · drag to orbit · scroll to zoom · choose First-person to walk", false);
        if (announce) showToast("Map overview enabled");
      }
      updatePlayerMarker();
    }

    function enterWalkPosition(position, target) {
      playerPosition.set(position[0], position[1] == null ? 5.6 : position[1], position[2]);
      camera.position.copy(playerPosition);
      camera.lookAt(target[0], 5.8, target[2]);
      walkBounds = worldVisible ? { minX: -108, maxX: 108, minZ: -72, maxZ: 78, minY: 5.6, maxY: 5.6 } : { minX: -19, maxX: 19, minZ: -14, maxZ: 18, minY: 5.6, maxY: 5.6 };
      updatePlayerMarker();
    }

    function updateWalking(delta) {
      if (viewMode !== "walk" || !movement.forward && !movement.backward && !movement.left && !movement.right) return;
      var distance = playerSpeed * delta;
      if (movement.forward) pointerControls.moveForward(distance);
      if (movement.backward) pointerControls.moveForward(-distance);
      if (movement.right) pointerControls.moveRight(distance);
      if (movement.left) pointerControls.moveRight(-distance);
      camera.position.x = Math.max(walkBounds.minX, Math.min(walkBounds.maxX, camera.position.x));
      camera.position.z = Math.max(walkBounds.minZ, Math.min(walkBounds.maxZ, camera.position.z));
      camera.position.y = walkBounds.minY;
      playerPosition.copy(camera.position);
      updatePlayerMarker();
    }

    function updateLayerVisibility() {
      Object.keys(layerGroups).forEach(function (key) { layerGroups[key].visible = !!layerState[key]; });
    }

    function setLocation(key, announce) {
      var config = locations[key];
      if (!config) return;
      activeKey = key;
      document.querySelectorAll("[data-location]").forEach(function (button) {
        button.setAttribute("aria-pressed", button.getAttribute("data-location") === key ? "true" : "false");
      });
      if (titleNode) titleNode.textContent = config.title;
      if (descriptionNode) descriptionNode.textContent = config.description;
      if (sourceNode) sourceNode.textContent = config.source;
      if (hudNode) hudNode.textContent = config.hud;
      if (statusNode) statusNode.textContent = config.status;
      destination.position.set(config.position[0], config.position[1], config.position[2]);
      destination.target.set(config.target[0], config.target[1], config.target[2]);
      if (config.kind === "interior") {
        pointerControls.unlock();
        world.visible = false;
        worldVisible = false;
        Object.keys(interiorGroups).forEach(function (name) { interiorGroups[name].visible = name === config.interior; });
        scene.fog.density = 0.0072;
        if (viewMode === "walk") enterWalkPosition([0, 5.6, 17], [0, 5.6, 0]);
      } else {
        world.visible = true;
        worldVisible = true;
        Object.keys(interiorGroups).forEach(function (name) { interiorGroups[name].visible = false; });
        scene.fog.density = 0.0043;
        updateLayerVisibility();
        if (viewMode === "walk") enterWalkPosition(config.spawn || [0, 5.6, 66], config.target);
      }
      updatePlayerMarker();
      if (announce) showToast(config.title + " · " + config.status);
    }

    function showToast(text) {
      if (!toastNode) return;
      window.clearTimeout(toastTimer);
      toastNode.textContent = text;
      toastNode.classList.add("is-visible");
      toastTimer = window.setTimeout(function () { toastNode.classList.remove("is-visible"); }, 2300);
    }

    document.querySelectorAll("[data-location]").forEach(function (button) {
      button.addEventListener("click", function () { setLocation(button.getAttribute("data-location"), true); });
    });
    var walkButton = document.querySelector('[data-action="walk"]');
    if (walkButton) walkButton.addEventListener("click", function () { setViewMode("walk", true); });
    var overviewButton = document.querySelector('[data-action="overview"]');
    if (overviewButton) overviewButton.addEventListener("click", function () { setViewMode("overview", true); });
    pointerControls.addEventListener("lock", function () {
      setModeHint("First-person view · WASD / arrows to walk · Esc to release", true);
      if (statusNode) statusNode.textContent = "First-person scene ready · walk freely";
    });
    pointerControls.addEventListener("unlock", function () {
      movement.forward = movement.backward = movement.left = movement.right = false;
      if (viewMode === "walk") setModeHint("Click the map to enter · WASD / arrows to walk · Esc to release", false);
    });
    canvas.addEventListener("click", function () {
      if (viewMode === "walk" && !pointerControls.isLocked) pointerControls.lock();
    });
    document.querySelectorAll("[data-layer]").forEach(function (input) {
      input.addEventListener("change", function () {
        layerState[input.getAttribute("data-layer")] = input.checked;
        if (worldVisible) updateLayerVisibility();
      });
    });
    var orbitButton = document.querySelector('[data-action="orbit"]');
    if (orbitButton) orbitButton.addEventListener("click", function () {
      orbitControls.autoRotate = !orbitControls.autoRotate;
      orbitButton.setAttribute("aria-pressed", orbitControls.autoRotate ? "true" : "false");
      orbitButton.textContent = orbitControls.autoRotate ? "Auto orbit" : "Manual view";
      showToast(orbitControls.autoRotate ? "Auto orbit resumed" : "Auto orbit paused");
    });
    var resetButton = document.querySelector('[data-action="reset"]');
    if (resetButton) resetButton.addEventListener("click", function () {
      setViewMode("walk", false);
      setLocation("castle", true);
    });

    var raycaster = new THREE.Raycaster();
    var pointer = new THREE.Vector2();
    var pointerDown = null;
    canvas.addEventListener("pointerdown", function (event) { pointerDown = { x: event.clientX, y: event.clientY }; });
    canvas.addEventListener("pointerup", function (event) {
      if (viewMode === "walk") return;
      if (!pointerDown || Math.hypot(event.clientX - pointerDown.x, event.clientY - pointerDown.y) > 6) return;
      var bounds = canvas.getBoundingClientRect();
      pointer.x = ((event.clientX - bounds.left) / bounds.width) * 2 - 1;
      pointer.y = -((event.clientY - bounds.top) / bounds.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      var hit = raycaster.intersectObjects(pickables, true).find(function (entry) { return entry.object.userData.location; });
      if (hit && locations[hit.object.userData.location]) setLocation(hit.object.userData.location, true);
    });

    function resize() {
      var width = Math.max(1, viewport.clientWidth);
      var height = Math.max(1, viewport.clientHeight);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
    }
    window.addEventListener("resize", resize);
    if (window.ResizeObserver) new ResizeObserver(resize).observe(viewport);
    resize();
    updateLayerVisibility();
    setViewMode("walk", false);
    setLocation("castle", false);

    document.addEventListener("keydown", function (event) {
      var movementKeys = { KeyW: "forward", ArrowUp: "forward", KeyS: "backward", ArrowDown: "backward", KeyA: "left", ArrowLeft: "left", KeyD: "right", ArrowRight: "right" };
      if (viewMode === "walk" && pointerControls.isLocked && movementKeys[event.code]) {
        movement[movementKeys[event.code]] = true;
        event.preventDefault();
        return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
      if (/^[1-9]$/.test(event.key)) {
        var order = ["castle", "grounds", "hogsmeade", "lake", "great-hall", "staircase", "potions", "library", "room-requirement"];
        var key = order[Number(event.key) - 1];
        if (key) { event.preventDefault(); setLocation(key, true); }
      }
      var extraShortcuts = { "0": "headmaster", g: "common-room", t: "astronomy", o: "owlery", k: "kitchens" };
      var shortcut = extraShortcuts[event.key.toLowerCase()];
      if (shortcut) { event.preventDefault(); setLocation(shortcut, true); }
      if (event.key.toLowerCase() === "r") { event.preventDefault(); setLocation(activeKey, true); }
    });
    document.addEventListener("keyup", function (event) {
      var movementKeys = { KeyW: "forward", ArrowUp: "forward", KeyS: "backward", ArrowDown: "backward", KeyA: "left", ArrowLeft: "left", KeyD: "right", ArrowRight: "right" };
      if (movementKeys[event.code]) movement[movementKeys[event.code]] = false;
    });

    var clock = new THREE.Clock();
    function animate() {
      var delta = Math.min(clock.getDelta(), 0.05);
      var elapsed = clock.elapsedTime;
      var ease = reducedMotion ? 1 : 0.075;
      updateWalking(delta);
      if (viewMode === "overview") {
        camera.position.lerp(destination.position, ease);
        orbitControls.target.lerp(destination.target, ease);
        orbitControls.update();
      }
      if (!reducedMotion) {
        scene.traverse(function (object) {
          if (object.userData && object.userData.wave != null && object.isMesh) object.rotation.z = Math.sin(elapsed * 1.5 + object.userData.wave) * 0.025;
        });
      }
      renderer.render(scene, camera);
      window.requestAnimationFrame(animate);
    }
    animate();

    if (statusNode) statusNode.textContent = "First-person scene ready · click to enter";
  }
})();
