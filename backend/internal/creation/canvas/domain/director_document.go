package domain

import (
	"encoding/binary"

	"github.com/google/uuid"
)

// NewDirectorDocument wraps a new scene in the current document format.
func NewDirectorDocument(scene DirectorConfig) DirectorConfig {
	mode := scene.Mode
	if mode != "dynamic" {
		mode = "static"
	}
	workspaces := &DirectorWorkspaces{
		Static:  emptyDirectorWorkspace(scene.ID, false),
		Dynamic: emptyDirectorWorkspace(scene.ID, true),
	}
	if mode == "dynamic" {
		workspaces.Dynamic = directorSceneData(scene)
	} else {
		workspaces.Static = directorSceneData(scene)
	}
	return DirectorConfig{ID: scene.ID, Title: scene.Title, Version: 2, Mode: mode, Workspaces: workspaces}
}

func emptyDirectorWorkspace(id uuid.UUID, animated bool) *DirectorSceneData {
	camera, shot := id, id
	salt := uint64(0x646972000001)
	if animated {
		salt++
	}
	binary.BigEndian.PutUint64(camera[8:], binary.BigEndian.Uint64(id[8:])^salt)
	binary.BigEndian.PutUint64(shot[8:], binary.BigEndian.Uint64(id[8:])^(salt+2))
	locked := false
	gridSnap, labels := false, true
	return &DirectorSceneData{
		Background: "#171717", EnvironmentIntensity: 1, GridVisible: true,
		GridSnap: &gridSnap, LabelsVisible: &labels, AspectRatio: "16:9",
		Ground:  &DirectorGround{Color: "#242424", Visible: true, Opacity: 1},
		Objects: []DirectorObject{}, Lights: []DirectorLight{},
		Cameras: []DirectorCamera{{
			ID: camera, Name: "机位", Transform: DirectorTransform{Position: []float64{5, 3, 7}, Rotation: []float64{0, 0, 0}, Scale: []float64{1, 1, 1}},
			Target: []float64{0, 1, 0}, LookAtMode: "coordinates", FocalLength: 35, FOV: 50, Aperture: 2.8,
			FocusDistance: 8, Near: 0.1, Far: 1000, Keyframes: []DirectorKeyframe{}, Locked: &locked,
		}},
		Shots:        []DirectorShot{{ID: shot, Name: "镜头", CameraID: camera, Duration: 20, FPS: 30, ShotSize: "medium", CameraMove: "static"}},
		ActiveShotID: shot,
	}
}

// UpgradeDirectorDocument is for the offline data migration. A flat static
// scene may contain hidden animation; retain it in the dynamic workspace.
func UpgradeDirectorDocument(scene DirectorConfig) (DirectorConfig, error) {
	switch scene.Version {
	case 2:
		return scene, scene.Validate()
	case 1:
		if !validDirector(scene) {
			return DirectorConfig{}, ErrInvalidCommand
		}
	default:
		return DirectorConfig{}, ErrInvalidCommand
	}
	document := NewDirectorDocument(scene)
	if document.Mode == "static" {
		hasMotion := false
		pose := *document.Workspaces.Static
		pose.Objects = append([]DirectorObject{}, pose.Objects...)
		pose.Cameras = append([]DirectorCamera{}, pose.Cameras...)
		for i := range pose.Objects {
			n := &pose.Objects[i]
			hasMotion = hasMotion || len(n.Keyframes) > 0 || len(n.MotionClips) > 0
			for _, track := range n.BoneTracks {
				hasMotion = hasMotion || len(track.Keyframes) > 0
			}
			n.Keyframes, n.MotionClips, n.ActiveMotionClipID, n.BoneTracks = []DirectorKeyframe{}, nil, nil, nil
		}
		for i := range pose.Cameras {
			hasMotion = hasMotion || len(pose.Cameras[i].Keyframes) > 0
			pose.Cameras[i].Keyframes = []DirectorKeyframe{}
		}
		if hasMotion {
			document.Workspaces.Dynamic = document.Workspaces.Static
			document.Workspaces.Static = &pose
		}
	}
	return document, document.Validate()
}
