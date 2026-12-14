// Build from the project root with go run ./scripts/build-windows.go.
package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const nodeDist = "node-v24.23.0-win-x64"
const nodeDigest = "7f8cb5585b380e593928948c25f94dedea987f5f5a8d51fbbf3b2a1511cc8772"

// The official ZIP also contains npm and development tools. Ship only Node and its license.
func addRuntime(out *zip.Writer) error {
	var data []byte
	var err error
	if path := os.Getenv("SOUNDFIELD_NODE_ZIP"); path != "" {
		data, err = os.ReadFile(path)
	} else {
		client := http.Client{Timeout: 5 * time.Minute}
		response, e := client.Get("https://nodejs.org/dist/v24.23.0/" + nodeDist + ".zip")
		if e != nil {
			return e
		}
		defer response.Body.Close()
		if response.StatusCode != http.StatusOK {
			return fmt.Errorf("下载 Node.js 失败：%s", response.Status)
		}
		data, err = io.ReadAll(io.LimitReader(response.Body, 128<<20))
	}
	if err != nil {
		return err
	}
	if fmt.Sprintf("%x", sha256.Sum256(data)) != nodeDigest {
		return fmt.Errorf("Node.js 压缩包的 SHA-256 校验失败")
	}
	archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return err
	}
	for _, name := range []string{"node.exe", "LICENSE"} {
		if err := addFile(out, "runtime/"+name, archive, nodeDist+"/"+name); err != nil {
			return err
		}
	}
	return nil
}

func addFile(out *zip.Writer, target string, source fs.FS, name string) error {
	src, err := source.Open(name)
	if err != nil {
		return err
	}
	defer src.Close()
	dest, err := out.Create(target)
	if err != nil {
		return err
	}
	_, err = io.Copy(dest, src)
	return err
}

func bundle(out *zip.Writer, stage string) error {
	if err := addRuntime(out); err != nil {
		return err
	}
	if err := addFile(out, "声场.exe", os.DirFS(stage), "声场.exe"); err != nil {
		return err
	}
	if err := addFile(out, "runtime/Go-LICENSE.txt", os.DirFS(runtime.GOROOT()), "LICENSE"); err != nil {
		return err
	}
	source := os.DirFS(".")
	if err := addFile(out, "desktop/lifecycle.mjs", source, "desktop/lifecycle.mjs"); err != nil {
		return err
	}
	for _, folder := range []string{"public", "server"} {
		err := fs.WalkDir(source, folder, func(name string, entry fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if strings.HasPrefix(entry.Name(), ".") {
				if entry.IsDir() {
					return fs.SkipDir
				}
				return nil
			}
			if entry.IsDir() {
				return nil
			}
			if !entry.Type().IsRegular() {
				return fmt.Errorf("无法打包非常规文件 %s", name)
			}
			return addFile(out, "desktop/"+name, source, name)
		})
		if err != nil {
			return err
		}
	}
	return nil
}

func build() error {
	metadata, err := os.ReadFile("package.json")
	if err != nil {
		return err
	}
	var pkg struct{ Version string }
	if err := json.Unmarshal(metadata, &pkg); err != nil {
		return err
	}
	if err := os.MkdirAll("dist", 0755); err != nil {
		return err
	}
	stage, err := os.MkdirTemp("dist", ".windows-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(stage)

	compile := exec.Command("go", "build", "-trimpath", "-buildvcs=false", "-ldflags=-H=windowsgui -s -w", "-o", filepath.Join(stage, "声场.exe"), "./desktop/windows/main_windows.go")
	compile.Env = append(os.Environ(), "GOOS=windows", "GOARCH=amd64", "CGO_ENABLED=0")
	compile.Stdout, compile.Stderr = os.Stdout, os.Stderr
	if err := compile.Run(); err != nil {
		return err
	}

	base := "Soundfield-" + pkg.Version + "-windows-x64.zip"
	temp := filepath.Join(stage, base)
	file, err := os.Create(temp)
	if err != nil {
		return err
	}
	archive := zip.NewWriter(file)
	writeErr := bundle(archive, stage)
	zipErr := archive.Close()
	closeErr := file.Close()
	for _, e := range []error{writeErr, zipErr, closeErr} {
		if e != nil {
			return e
		}
	}
	target := filepath.Join("dist", base)
	if err := os.Rename(temp, target); err != nil {
		return err
	}
	fmt.Println(target)
	return nil
}

func main() {
	if err := build(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
