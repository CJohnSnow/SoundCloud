// The Windows GUI build uses only the standard library.
package main

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

var (
	user32              = syscall.NewLazyDLL("user32.dll")
	findWindowEx        = user32.NewProc("FindWindowExW")
	windowPID           = user32.NewProc("GetWindowThreadProcessId")
	isWindowVisible     = user32.NewProc("IsWindowVisible")
	edgeWindowClass, _  = syscall.UTF16PtrFromString("Chrome_WidgetWin_1")
	isIconic            = user32.NewProc("IsIconic")
	showWindowAsync     = user32.NewProc("ShowWindowAsync")
	setForegroundWindow = user32.NewProc("SetForegroundWindow")
	postMessage         = user32.NewProc("PostMessageW")
	messageBox          = user32.NewProc("MessageBoxW")
	kernel32            = syscall.NewLazyDLL("kernel32.dll")
	createJob           = kernel32.NewProc("CreateJobObjectW")
	setJobInfo          = kernel32.NewProc("SetInformationJobObject")
	assignProcessToJob  = kernel32.NewProc("AssignProcessToJobObject")
)

func main() {
	if err := run(); err != nil {
		title, _ := syscall.UTF16PtrFromString("声场")
		message, _ := syscall.UTF16PtrFromString(err.Error())
		messageBox.Call(0, uintptr(unsafe.Pointer(message)), uintptr(unsafe.Pointer(title)), 0x10)
		os.Exit(1)
	}
}

func run() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	cache, err := os.UserCacheDir()
	if err != nil {
		return fmt.Errorf("无法定位 Windows 本地资料夹：%w", err)
	}
	data := filepath.Join(cache, "Soundfield")
	if err := os.MkdirAll(data, 0700); err != nil {
		return err
	}

	lock, err := claimInstance(filepath.Join(data, "desktop.lock"))
	if err != nil || lock == nil {
		return err
	}
	defer lock.Close()

	edge := locateEdge()
	if edge == "" {
		return errors.New("找不到 Microsoft Edge。请安装 Microsoft Edge 稳定版，再打开声场。")
	}
	if err := containChildren(); err != nil {
		return fmt.Errorf("无法初始化 Windows 进程管理：%w", err)
	}

	root := filepath.Dir(exe)
	node := filepath.Join(root, "runtime", "node.exe")
	script := filepath.Join(root, "desktop", "lifecycle.mjs")
	for _, file := range []string{node, script} {
		if _, err := os.Stat(file); err != nil {
			return fmt.Errorf("安装文件缺失，请完整解压声场压缩包。\n%s", file)
		}
	}
	service := exec.Command(node, script)
	service.Dir = filepath.Dir(script)
	service.Env = append(os.Environ(), "PORT=0", "SOUNDFIELD_DATA="+data)
	service.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000} // CREATE_NO_WINDOW
	lifetime, err := service.StdinPipe()
	if err != nil {
		return err
	}
	defer lifetime.Close()
	output, err := service.StdoutPipe()
	if err != nil {
		return err
	}
	if err := service.Start(); err != nil {
		return fmt.Errorf("无法启动本地音乐服务：%w", err)
	}

	ready := make(chan string, 1)
	done := make(chan struct{})
	var serviceError error
	go func() {
		readServiceURL(output, ready)
		serviceError = service.Wait()
		close(done)
	}()
	defer func() {
		lifetime.Close()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			service.Process.Kill()
			<-done
		}
	}()
	var address string
	select {
	case address = <-ready:
	case <-done:
		return serviceStopped(serviceError)
	case <-time.After(20 * time.Second):
		return errors.New("本地音乐服务启动超时。请重新打开声场。")
	}

	browser := exec.Command(edge, "--app="+address, "--user-data-dir="+filepath.Join(data, "EdgeProfile"),
		"--no-first-run", "--no-default-browser-check", "--disable-background-mode", "--window-size=1340,860")
	if err := browser.Start(); err != nil {
		return fmt.Errorf("无法启动 Microsoft Edge：%w", err)
	}
	browserDone := make(chan struct{})
	go func() { browser.Wait(); close(browserDone) }()
	pid := uint32(browser.Process.Pid)
	defer func() {
		if window := browserWindow(pid); window != 0 {
			postMessage.Call(window, 0x0010, 0, 0)
		} // WM_CLOSE
		select {
		case <-browserDone:
		case <-time.After(2 * time.Second):
			browser.Process.Kill()
			<-browserDone
		}
	}()

	// Edge may keep its browser process alive after the user closes the app window.
	// Track the real window as well as browser termination.
	tick := time.NewTicker(200 * time.Millisecond)
	defer tick.Stop()
	deadline := time.Now().Add(30 * time.Second)
	seen := false
	var lastSeen time.Time
	for {
		select {
		case <-done:
			return serviceStopped(serviceError)
		case <-browserDone:
			if !seen {
				return errors.New("Microsoft Edge 在声场窗口打开前已退出。请重新打开应用。")
			}
			return nil
		case now := <-tick.C:
			if window := browserWindow(pid); window != 0 {
				if !seen {
					if _, err := fmt.Fprintln(lock, pid); err != nil {
						return err
					}
					seen = true
				}
				lastSeen = now
			} else if seen && now.Sub(lastSeen) > 800*time.Millisecond {
				return nil
			} else if !seen && now.After(deadline) {
				return errors.New("等待 Microsoft Edge 打开声场窗口超时。请检查 Edge 能否正常启动。")
			}
		}
	}
}

func serviceStopped(err error) error {
	if err != nil {
		return fmt.Errorf("本地音乐服务已停止，请重新打开声场。\n%w", err)
	}
	return errors.New("本地音乐服务已停止，请重新打开声场。")
}

func readServiceURL(output io.Reader, ready chan<- string) {
	scanner := bufio.NewScanner(output)
	for scanner.Scan() {
		const prefix = "http://127.0.0.1:"
		port, ok := strings.CutPrefix(strings.TrimSpace(scanner.Text()), prefix)
		n, err := strconv.ParseUint(port, 10, 16)
		if ok && err == nil && n > 0 {
			ready <- prefix + strconv.FormatUint(n, 10)
			break
		}
	}
	// Continue draining the pipe until the service closes it, before calling Wait.
	io.Copy(io.Discard, output)
}

func locateEdge() string {
	for _, name := range []string{"ProgramFiles(x86)", "ProgramFiles", "LocalAppData"} {
		if dir := os.Getenv(name); dir != "" {
			path := filepath.Join(dir, "Microsoft", "Edge", "Application", "msedge.exe")
			if info, err := os.Stat(path); err == nil && !info.IsDir() {
				return path
			}
		}
	}
	return ""
}

// Only one writer can hold this file across copies of the unpacked app. Windows
// releases the handle on process exit, including termination from Task Manager.
func claimInstance(path string) (*os.File, error) {
	name, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	deadline := time.Now().Add(55 * time.Second)
	for {
		h, err := syscall.CreateFile(name, syscall.GENERIC_WRITE, syscall.FILE_SHARE_READ, nil,
			syscall.CREATE_ALWAYS, syscall.FILE_ATTRIBUTE_NORMAL, 0)
		if err == nil {
			return os.NewFile(uintptr(h), path), nil
		}
		if !errors.Is(err, syscall.Errno(32)) {
			return nil, fmt.Errorf("无法打开资料库锁：%w", err)
		} // ERROR_SHARING_VIOLATION
		contents, _ := os.ReadFile(path)
		pid, err := strconv.ParseUint(strings.TrimSpace(string(contents)), 10, 32)
		if err == nil {
			if window := browserWindow(uint32(pid)); window != 0 {
				if minimized, _, _ := isIconic.Call(window); minimized != 0 {
					showWindowAsync.Call(window, 9)
				} // SW_RESTORE
				setForegroundWindow.Call(window)
				return nil, nil
			}
		}
		if time.Now().After(deadline) {
			return nil, errors.New("声场已在使用此资料库，请检查其他 Windows 会话或重新打开应用。")
		}
		time.Sleep(200 * time.Millisecond)
	}
}

func browserWindow(pid uint32) uintptr {
	var window uintptr
	for {
		window, _, _ = findWindowEx.Call(0, window, uintptr(unsafe.Pointer(edgeWindowClass)), 0)
		if window == 0 {
			return 0
		}
		var owner uint32
		windowPID.Call(window, uintptr(unsafe.Pointer(&owner)))
		if owner == pid {
			if visible, _, _ := isWindowVisible.Call(window); visible != 0 {
				return window
			}
		}
	}
}

// These mirror the Win64 layouts of JOBOBJECT_EXTENDED_LIMIT_INFORMATION and its
// basic limits. An unnamed, non-inheritable job handle lives until launcher exit.
type basicJobLimits struct {
	processTime, jobTime         int64
	flags                        uint32
	minWorkingSet, maxWorkingSet uintptr
	activeProcesses              uint32
	affinity                     uintptr
	priority, scheduling         uint32
}
type extendedJobLimits struct {
	basic        basicJobLimits
	ioCounters   [6]uint64
	memoryLimits [4]uintptr
}

func containChildren() error {
	job, _, err := createJob.Call(0, 0)
	if job == 0 {
		return err
	}
	var limits extendedJobLimits
	limits.basic.flags = 0x2000 // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	ok, _, err := setJobInfo.Call(job, 9, uintptr(unsafe.Pointer(&limits)), unsafe.Sizeof(limits))
	if ok == 0 {
		syscall.CloseHandle(syscall.Handle(job))
		return err
	}
	self, err := syscall.GetCurrentProcess()
	if err != nil {
		syscall.CloseHandle(syscall.Handle(job))
		return err
	}
	ok, _, err = assignProcessToJob.Call(job, uintptr(self))
	if ok == 0 {
		syscall.CloseHandle(syscall.Handle(job))
		return err
	}
	// Windows closes this handle when the launcher exits. The job covers both
	// children and their descendants from creation, even if the launcher crashes.
	return nil
}
